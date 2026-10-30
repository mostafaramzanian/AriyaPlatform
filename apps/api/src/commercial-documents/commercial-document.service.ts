import { Inject, Injectable, Logger } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { AuditService } from '../common/audit.service';
import { RequestContextService } from '../common/request-context.service';
import { reconstructEstimate } from '../pricing/pricing-snapshot';
import type { EngineResult, PricedLine } from '../pricing/pricing-engine';
import type { IStorageProvider } from '../storage/i-storage.provider';
import {
  COMMERCIAL_LIMITS,
  defaultValidityDays,
  pdfFontCandidatePaths,
  sellerProfile,
  type CommercialDocumentActorType,
  type CommercialDocumentStatus,
  type CommercialDocumentType,
} from './commercial-document.constants';
import {
  CommercialDocumentError,
  isCommercialDocumentError,
  type CommercialDocumentErrorCode,
} from './commercial-document.errors';
import { canTransition, effectiveStatus, isEditable } from './commercial-document.lifecycle';
import { buildCommercialDocumentTemplate } from './commercial-document.pdf';
import {
  buildDocumentView,
  type DocumentView,
  type StoredDocumentLine,
} from './commercial-document.view';
import {
  CommercialDocumentRepository,
  type ArtifactInput,
  type CreateDocumentInput,
  type DocumentAggregate,
  type DocumentRow,
  type NewLineInput,
  type SnapshotRow,
  type TenantScope,
} from './commercial-document.repository';
import { PDF_RENDERER, type PdfRenderer } from './pdf-renderer.port';
/**
 * PHASE 8.4 §3/§6/§8/§12: the orchestration — the ONLY place a document is created, advanced, rendered,
 * stored and audited.
 *
 * WHERE EVERY OTHER FILE STOPS, THIS ONE STARTS. The constants read configuration, the lifecycle
 * answers "is this edge permitted", the view states what a reader sees, the template prints it, the
 * repository talks to Postgres. None of those may decide WHAT HAPPENS NEXT; that decision is here, and
 * it is deliberately the only thing here. Every method is: read the state, ask the pure files what is
 * permitted, then write the facts in ONE transaction.
 *
 * THE FOUR PROPERTIES THIS FILE EXISTS TO MAKE TRUE, and the mechanism for each:
 *
 *   1. A DOCUMENT IS A COPY OF A SNAPSHOT, NOT A VIEW OF ONE (§4). Creation reads 8.2's estimate row
 *      once and writes the lines, the totals and the versions onto the document. No code path below
 *      reads a price list, and no amount is ever recomputed — the response view is built from the
 *      STORED row.
 *
 *   2. ISSUING IS ONE COMMIT THAT EITHER HAPPENS OR DOES NOT (§6/§8). The number is allocated, the
 *      artifact is rendered and uploaded, and the row is transitioned to `ISSUED` with that artifact
 *      inside a SINGLE transaction. A storage failure rolls back the number too, so a customer can
 *      never receive a number without a document — and the table's `issued_consistency` CHECK agrees,
 *      because it refuses a row that is numbered without an artifact.
 *
 *   3. AN ISSUED DOCUMENT IS NEVER EDITED, IT IS SUPERSEDED (§5). Every mutating method either requires
 *      `DRAFT` (edits) or writes a lifecycle edge the table permits; "changing" an issued document is
 *      `replace`, which creates version N+1 and points the old row forward.
 *
 *   4. NOTHING IS DELETED, AND THE HISTORY SAYS WHO (§12). Every write also appends a
 *      `CommercialDocumentEvent` in the same transaction and hands the same fact to the platform audit.
 *      The event's `platformAuditWritten` records whether that hand-over happened, and it is decided AT
 *      INSERT because the event table is append-only by trigger (a later UPDATE would be refused) —
 *      which is why the audit call sits before the event insert rather than after the commit.
 *
 * WHY THE RENDERING HAPPENS INSIDE THE TRANSACTION. It looks like the expensive thing in the wrong
 * place, and it is the only ordering that satisfies three requirements at once: the PDF prints the
 * document NUMBER (§7), the number must not be consumed unless the artifact commits, and the CHECK
 * constraint refuses a numbered row without an artifact. Rendering before the transaction would have to
 * print a placeholder number — a PDF that does not match its own row — and rendering after it would
 * leave a numbered row with no artifact. The cost is a transaction that lives as long as one page
 * render (bounded by the renderer's own timeout), on a human-triggered operation.
 */

/** Who is acting, and in which tenant. AUTHORIZATION IS NOT DECIDED HERE beyond the scope rules: the
 *  controller's guard and `@Roles` decide what a role may reach (§11), and this type carries only what
 *  the SERVICE needs to refuse a cross-tenant read or write. */
export interface CommercialDocumentActor extends TenantScope {
  /** The authenticated principal, or `null` for a system/public action. Never taken from a body. */
  actorId: string | null;
  actorType: CommercialDocumentActorType;
}

/** One entry of the append-only lifecycle log, as an API consumer sees it (§12). */
export interface CommercialDocumentEventView {
  occurredAt: string;
  /** `null` when the event did not move the document (a creation, an edit, a replacement pointer). */
  fromStatus: CommercialDocumentStatus | null;
  toStatus: CommercialDocumentStatus;
  action: string;
  actorType: CommercialDocumentActorType;
  actorId: string | null;
  note: string | null;
  /** Whether the same event was also handed to the platform audit — recorded, never assumed. */
  platformAuditWritten: boolean;
}

/** What the API answers with: the document as a reader sees it, its history, and its artifact. */
export interface CommercialDocumentResponse {
  document: DocumentView;
  history: CommercialDocumentEventView[];
  artifact: {
    /** A short-lived signed URL, or `null` while the document has no artifact (i.e. before issuance). */
    url: string | null;
    expiresInSeconds: number;
    fileName: string | null;
  };
}

/** A row of the operator's list — the view's headline facts, without the lines. */
export interface CommercialDocumentListItem {
  id: string;
  documentType: CommercialDocumentType;
  /** The status a READER sees: a lapsed `ISSUED` document lists as `EXPIRED` without being written. */
  status: CommercialDocumentStatus;
  documentNumber: string | null;
  version: number;
  customerName: string;
  customerCompany: string | null;
  currencyCode: string;
  oneTimeTotal: string;
  recurringMonthlyTotal: string;
  firstYearTotal: string;
  validUntil: Date;
  issueDate: Date | null;
  hasArtifact: boolean;
  createdAt: Date;
}

/** The lifecycle actions this phase performs, as the event log names them. */
export const COMMERCIAL_DOCUMENT_ACTIONS = {
  created: 'CREATED',
  updated: 'UPDATED',
  submitted: 'SUBMITTED',
  approved: 'APPROVED',
  returnedToDraft: 'RETURNED_TO_DRAFT',
  issued: 'ISSUED',
  accepted: 'ACCEPTED',
  rejected: 'REJECTED',
  expired: 'EXPIRED',
  cancelled: 'CANCELLED',
  superseded: 'SUPERSEDED_BY_NEW_VERSION',
} as const;

/** The lifecycle targets a generic transition may name. `ISSUED` is absent ON PURPOSE: issuing needs a
 *  rendered artifact, so it has its own method rather than a flag here. */
export type CommercialDocumentTransitionTarget = Exclude<CommercialDocumentStatus, 'ISSUED'>;

/** The event-log action each transition target is recorded as. */
const ACTION_BY_TARGET: Record<CommercialDocumentTransitionTarget, string> = {
  DRAFT: COMMERCIAL_DOCUMENT_ACTIONS.returnedToDraft,
  PENDING_REVIEW: COMMERCIAL_DOCUMENT_ACTIONS.submitted,
  APPROVED: COMMERCIAL_DOCUMENT_ACTIONS.approved,
  ACCEPTED: COMMERCIAL_DOCUMENT_ACTIONS.accepted,
  REJECTED: COMMERCIAL_DOCUMENT_ACTIONS.rejected,
  EXPIRED: COMMERCIAL_DOCUMENT_ACTIONS.expired,
  CANCELLED: COMMERCIAL_DOCUMENT_ACTIONS.cancelled,
};

/** How a document is created: from a pricing snapshot, for a named customer, with a validity window. */
export interface CommercialDocumentDraft {
  documentType: CommercialDocumentType;
  customerName: string;
  customerCompany?: string | null;
  customerEmail?: string | null;
  customerPhone?: string | null;
  customerAddress?: string | null;
  customerReference?: string | null;
  notes?: string | null;
  /** An ISO date (`YYYY-MM-DD`), or absent for this deployment's configured window. */
  validUntil?: string;
}

/** The fields a caller may edit, and they are editable ONLY while the document is a `DRAFT` (§5). */
export interface CommercialDocumentDraftPatch {
  customerName?: string;
  customerCompany?: string | null;
  customerEmail?: string | null;
  customerPhone?: string | null;
  customerAddress?: string | null;
  customerReference?: string | null;
  notes?: string | null;
  validUntil?: string;
}

@Injectable()
export class CommercialDocumentService {
  private readonly logger = new Logger(CommercialDocumentService.name);

  constructor(
    private readonly repository: CommercialDocumentRepository,
    @Inject(PDF_RENDERER) private readonly renderer: PdfRenderer,
    @Inject('IStorageProvider') private readonly storage: IStorageProvider,
    private readonly audit: AuditService,
  ) {}

  // -----------------------------------------------------------------------------------------------
  // Reads
  // -----------------------------------------------------------------------------------------------

  /**
   * The operator's list, scoped by the repository and NOT by the caller's query.
   *
   * THE STATUS IS EFFECTIVE, NOT STORED. An issued offer whose validity ended yesterday reads as
   * `EXPIRED` here without any row being written (§5) — the same rule the single-document read applies,
   * so a list and a detail page can never disagree about whether an offer is still open.
   */
  async list(
    query: { status?: CommercialDocumentStatus; documentType?: CommercialDocumentType; limit?: number },
    actor: CommercialDocumentActor,
    at: Date = new Date(),
  ): Promise<{ items: CommercialDocumentListItem[]; hasMore: boolean }> {
    const page = await this.repository.list(this.scopeOf(actor), query);

    // FIELD BY FIELD, never a spread: the select carries `pdfObjectKey`, which is an internal storage
    // key rather than something a reader needs, and a spread would publish it the day a column is added.
    const items = page.items.map((row): CommercialDocumentListItem => ({
      id: row.id,
      documentType: row.documentType,
      status: effectiveStatus(row.status, row.validUntil, at),
      documentNumber: row.documentNumber,
      version: row.version,
      customerName: row.customerName,
      customerCompany: row.customerCompany,
      currencyCode: row.currencyCode,
      oneTimeTotal: row.oneTimeTotal,
      recurringMonthlyTotal: row.recurringMonthlyTotal,
      firstYearTotal: row.firstYearTotal,
      validUntil: row.validUntil,
      issueDate: row.issueDate,
      hasArtifact: row.pdfObjectKey !== null,
      createdAt: row.createdAt,
    }));

    return { items, hasMore: page.hasMore };
  }

  /** One document, exactly as a reader, the API and the PDF agree about it. */
  async get(
    id: string,
    actor: CommercialDocumentActor,
    at: Date = new Date(),
  ): Promise<CommercialDocumentResponse> {
    const aggregate = await this.requireAggregate(id, actor);
    return {
      document: await this.viewOf(aggregate.document, aggregate.lines, at),
      history: aggregate.events.map((event) => this.eventViewOf(event)),
      artifact: await this.artifactLink(aggregate.document),
    };
  }

  /**
   * The document as printable HTML, for a preview that is the SAME template the PDF is built from.
   *
   * WHY A PREVIEW ROUTE EXISTS AT ALL. The one claim §10 asks for — the PDF and the API agree — is
   * easiest to trust when the page an operator looks at is produced by the same function that produces
   * the artifact. Nothing here is stored: a preview is a rendering of the STORED row at this moment,
   * which is why it needs no artifact and is available for a draft.
   */
  async previewHtml(id: string, actor: CommercialDocumentActor, at: Date = new Date()): Promise<{
    html: string;
    footerHtml: string;
  }> {
    const aggregate = await this.requireAggregate(id, actor);
    const view = await this.viewOf(aggregate.document, aggregate.lines, at);
    return buildCommercialDocumentTemplate(view);
  }

  // -----------------------------------------------------------------------------------------------
  // Writes — every one of them takes one transaction, and every one of them logs its event inside it
  // -----------------------------------------------------------------------------------------------

  /**
   * Creates a `DRAFT` from a pricing snapshot (§4).
   *
   * THE SNAPSHOT IS READ ONCE, AND ONLY THE SNAPSHOT. Everything the document will ever claim about its
   * prices — the lines, the totals, the currency, the contract length, the engine and formula versions —
   * is copied here, so a price list that changes (or is deleted) tomorrow cannot alter a document that
   * exists today. `reconstructEstimate` is 8.2's OWN reader for that row: this phase does not get to
   * reinterpret an estimate, and it must not re-derive a total.
   */
  async createFromSnapshot(
    estimateId: string,
    draft: CommercialDocumentDraft,
    actor: CommercialDocumentActor,
    at: Date = new Date(),
  ): Promise<CommercialDocumentResponse> {
    const snapshot = await this.requireSnapshot(estimateId, actor);
    const material = this.materialOf(
      snapshot,
      draft,
      actor,
      at,
      { version: 1, rootDocumentId: null, supersedesDocumentId: null },
      this.ownerTenantOf(snapshot, actor),
    );

    const created = await this.repository.transaction(async (tx) => {
      const document = await this.repository.createDocument(tx, material.input);
      await this.repository.createLines(tx, document.id, material.lines);

      const auditWritten = await this.writeAudit(
        COMMERCIAL_DOCUMENT_ACTIONS.created,
        document.id,
        actor,
        {
          newValue: {
            documentType: document.documentType,
            estimateId: document.estimateId,
            version: document.version,
            status: document.status,
          },
        },
      );

      // THE CREATING EVENT: `fromStatus` is NULL because nothing moved — the one case the table's CHECK
      // allows a null `from` for, and the only honest way to say "this document started here".
      await this.repository.appendEvent(tx, document.id, {
        fromStatus: null,
        toStatus: 'DRAFT',
        actorType: actor.actorType,
        actorId: actor.actorId,
        action: COMMERCIAL_DOCUMENT_ACTIONS.created,
        note: null,
        platformAuditWritten: auditWritten,
      });

      return { document, auditWritten };
    });

    this.logger.log(
      { stage: 'document.created', documentId: created.document.id, documentType: created.document.documentType },
      'Commercial document drafted',
    );

    return {
      document: await this.viewOf(created.document, material.lines, at),
      history: [
        {
          occurredAt: at.toISOString(),
          fromStatus: null,
          toStatus: 'DRAFT',
          action: COMMERCIAL_DOCUMENT_ACTIONS.created,
          actorType: actor.actorType,
          actorId: actor.actorId,
          note: null,
          platformAuditWritten: created.auditWritten,
        },
      ],
      artifact: await this.artifactLink(created.document),
    };
  }

  /**
   * Edits a `DRAFT` in place — customer details, notes, and the validity window (§5).
   *
   * NOTHING ELSE IS EDITABLE, AND THAT IS THE POINT. An amount, a line, a currency or a version cannot
   * be patched here: the amounts are the snapshot's, and "changing" them is a new document. The
   * repository's `updateDraft` carries `status: 'DRAFT'` in its WHERE clause as well, so this cannot
   * write a row that moved between the read and the update.
   */
  async updateDraft(
    id: string,
    patch: CommercialDocumentDraftPatch,
    actor: CommercialDocumentActor,
    at: Date = new Date(),
  ): Promise<CommercialDocumentResponse> {
    const aggregate = await this.requireAggregate(id, actor);
    const document = aggregate.document;

    if (!isEditable(document.status)) {
      throw new CommercialDocumentError(
        'DOCUMENT_NOT_EDITABLE',
        `A ${document.status} document is not editable; create a new version instead.`,
        { documentId: id, status: document.status },
      );
    }

    const fields = this.patchFields(patch, at);
    if (Object.keys(fields).length === 0) {
      throw new CommercialDocumentError('DOCUMENT_NOT_EDITABLE', 'This request changes nothing.', {
        documentId: id,
      });
    }

    const updated = await this.repository.transaction(async (tx) => {
      const row = await this.repository.updateDraft(tx, id, fields);
      if (!row) return null;

      const auditWritten = await this.writeAudit(COMMERCIAL_DOCUMENT_ACTIONS.updated, id, actor, {
        changedFields: Object.keys(fields),
        oldValue: { status: document.status, validUntil: document.validUntil },
        newValue: { validUntil: row.validUntil },
      });

      // AN EDIT MOVES NOTHING. `fromStatus: null` records that the document did not change state —
      // the alternative (`DRAFT -> DRAFT`) is refused by the table's CHECK for the right reason: a
      // status transition that changes no status is not a transition.
      await this.repository.appendEvent(tx, id, {
        fromStatus: null,
        toStatus: row.status,
        actorType: actor.actorType,
        actorId: actor.actorId,
        action: COMMERCIAL_DOCUMENT_ACTIONS.updated,
        note: 'Draft updated',
        platformAuditWritten: auditWritten,
      });

      return { row, auditWritten };
    });

    if (!updated) {
      throw new CommercialDocumentError(
        'DOCUMENT_NOT_EDITABLE',
        'The document was not a draft any more when this edit was applied.',
        { documentId: id },
      );
    }

    return {
      document: await this.viewOf(updated.row, aggregate.lines, at),
      history: [
        ...aggregate.events.map((event) => this.eventViewOf(event)),
        this.eventViewFor(
          null,
          updated.row.status,
          COMMERCIAL_DOCUMENT_ACTIONS.updated,
          actor,
          'Draft updated',
          at,
          updated.auditWritten,
        ),
      ],
      artifact: await this.artifactLink(updated.row),
    };
  }

  /**
   * Advances a document along a permitted lifecycle edge: submit, approve, return to draft, cancel, and
   * the customer's accept/reject, or back-office expiry (§5).
   *
   * THE EDGE IS ASKED ABOUT, NOT ASSUMED. `canTransition` is the only authority on whether the step is
   * permitted, and it is deliberately stricter than the edge table (an `APPROVED` document whose window
   * lapsed is refused issuance by the same call that refuses an illegal edge). The repository then
   * re-states the state it expects in its WHERE clause, so losing a race is a `409`, not a second
   * approval recorded in the log.
   *
   * `ISSUED` IS NOT A TARGET HERE. Issuing needs a rendered artifact, so it is `issue()` — a generic
   * route that accepted `ISSUED` could produce a numbered document with no PDF, which the database would
   * refuse anyway, and a caller should not have to learn that from a 500.
   */
  async transition(
    id: string,
    to: CommercialDocumentTransitionTarget,
    actor: CommercialDocumentActor,
    note: string | null = null,
    at: Date = new Date(),
  ): Promise<CommercialDocumentResponse> {
    if ((to as CommercialDocumentStatus) === 'ISSUED') {
      throw new CommercialDocumentError(
        'DOCUMENT_TRANSITION_NOT_ALLOWED',
        'Issuing is not a plain transition: it allocates a number and stores a rendered artifact.',
        { documentId: id, requestedStatus: to },
      );
    }

    const aggregate = await this.requireAggregate(id, actor);
    const document = aggregate.document;
    this.assertEdge(document.status, to, document.validUntil, at, id);

    if (to === 'EXPIRED' && document.documentNumber === null) {
      // AN UNISSUED DOCUMENT CANNOT BE MATERIALISED AS EXPIRED, and this is a constraint rather than a
      // preference: the table's issued-consistency CHECK requires `EXPIRED` to carry a number, an issue
      // date and an artifact, because "expired" is a state of an OFFER that was made. An approval whose
      // window lapsed is already reported as expired on every read (`effectiveStatus`), so writing the
      // state would claim a PDF this document never had.
      throw new CommercialDocumentError(
        'DOCUMENT_NOT_ISSUED',
        'This document was never issued, so it cannot be marked expired; a lapsed approval already reads as expired.',
        { documentId: id, status: document.status },
      );
    }

    const action = ACTION_BY_TARGET[to];
    // ONLY THE ATTRIBUTION COLUMNS MOVE WITH A TRANSITION. The document's `notes` belong to its author —
    // the step's note goes to the EVENT log, where it describes the step rather than editing the offer.
    const fields: { approvedByActorId?: string | null } = {};
    if (to === 'APPROVED') fields.approvedByActorId = actor.actorId;

    const updated = await this.repository.transaction(async (tx) => {
      const row = await this.repository.transition(tx, id, document.status, to, fields);
      if (!row) return null;

      const auditWritten = await this.writeAudit(action, id, actor, {
        oldValue: { status: document.status },
        newValue: { status: row.status },
        reason: note,
      });

      await this.repository.appendEvent(tx, id, {
        fromStatus: document.status,
        toStatus: to,
        actorType: actor.actorType,
        actorId: actor.actorId,
        action,
        note,
        platformAuditWritten: auditWritten,
      });

      this.logger.log(
        { stage: 'document.transition', documentId: id, from: document.status, to, action },
        'Commercial document transitioned',
      );

      return { row, auditWritten };
    });

    if (!updated) {
      throw new CommercialDocumentError(
        'DOCUMENT_REVISION_CONFLICT',
        'The document changed state while this step was being applied.',
        { documentId: id, expectedStatus: document.status, requestedStatus: to },
      );
    }

    return {
      document: await this.viewOf(updated.row, aggregate.lines, at),
      history: [
        ...aggregate.events.map((event) => this.eventViewOf(event)),
        this.eventViewFor(document.status, to, action, actor, note, at, updated.auditWritten),
      ],
      artifact: await this.artifactLink(updated.row),
    };
  }

  /**
   * ISSUES the document: number, artifact and state in ONE commit (§6/§8).
   *
   * THE ORDER INSIDE THE TRANSACTION IS THE CONTRACT, and each step depends on the one before it:
   *
   *   1. ALLOCATE THE NUMBER. One atomic upsert-and-increment, so two concurrent issuances are
   *      serialised by the database and neither can take the other's number.
   *   2. BUILD THE VIEW FOR THE ROW WE ARE ABOUT TO WRITE. The projection carries the allocated number,
   *      `status: ISSUED` and the issue instants, so the PDF prints exactly the state the row reaches —
   *      not a placeholder, and not a status the row never had.
   *   3. RENDER AND HASH. A missing Persian font refuses BEFORE this point (a 503 that consumes
   *      nothing); a render failure refuses here, and the number rolls back with the transaction.
   *   4. STORE THE BYTES, at a key that contains their own hash, so the same bytes can only ever live at
   *      one key and a retried upload of the same content is not a second artifact.
   *   5. TRANSITION WITH THE ARTIFACT in a single UPDATE, which is what the table's issued-consistency
   *      CHECK requires and the freeze trigger then guarantees.
   *   6. AUDIT, THEN LOG THE EVENT. The audit is written while the transaction is still open because the
   *      event's `platformAuditWritten` is decided at INSERT (the log is append-only by trigger) — and
   *      the risky work of steps 3-5 is already behind us at this point.
   */
  async issue(
    id: string,
    actor: CommercialDocumentActor,
    at: Date = new Date(),
  ): Promise<CommercialDocumentResponse> {
    // THE FONT IS RESOLVED BEFORE THE TRANSACTION, so a deployment that cannot print Persian refuses
    // without allocating a number or opening a transaction at all.
    const fontWoff2Path = this.resolveFontPath();

    const aggregate = await this.requireAggregate(id, actor);
    const document = aggregate.document;
    this.assertEdge(document.status, 'ISSUED', document.validUntil, at, id);

    const issued = await this.repository.transaction(async (tx) => {
      const allocation = await this.repository.allocateDocumentNumber(tx, document.documentType, at);
      const issueDate = startOfUtcDay(at);

      const supersededDocumentNumber =
        document.supersedesDocumentId === null
          ? null
          : await this.repository.findNumber(document.supersedesDocumentId);

      const view = buildDocumentView({
        // THE PROJECTION IS THE ROW WE ARE ABOUT TO WRITE, field for field. It is not an idea of the
        // row: the `transition` below writes exactly these values, plus the artifact.
        document: {
          ...document,
          status: 'ISSUED',
          documentNumber: allocation.documentNumber,
          issueDate,
          issuedAt: at,
        },
        lines: aggregate.lines,
        seller: sellerProfile(),
        now: at,
        appliedTaxLines: document.taxLinesApplied,
        supersededDocumentNumber,
      });

      const bytes = await this.render(view, fontWoff2Path);


      const sha256 = createHash('sha256').update(bytes).digest('hex');
      const objectKey = this.artifactKey(document, sha256);

      try {
        await this.storage.upload(objectKey, bytes, 'application/pdf');
      } catch (error) {
        // The bytes may or may not have landed; the key is content-addressed, so removing it is safe and
        // a next attempt writes the same key with the same content.
        await this.storage.delete(objectKey).catch(() => undefined);
        this.logger.error(
          { stage: 'artifact.upload.failed', documentId: id, reason: reasonOf(error) },
          'Commercial document artifact could not be stored',
        );
        throw new CommercialDocumentError(
          'PDF_STORAGE_FAILED',
          'The rendered document could not be stored; nothing was issued.',
          { documentId: id },
        );
      }

      const artifact: ArtifactInput = {
        objectKey,
        sha256,
        bytes: bytes.byteLength,
        generatedAt: at,
        // THE IMPLEMENTATION'S OWN VERSION, as the port requires: a change in the renderer's behaviour is
        // visible on every artifact it produced, which is what makes a stored PDF explainable later.
        rendererVersion: this.renderer.version,
      };

      const row = await this.repository.transition(tx, id, document.status, 'ISSUED', {
        documentNumber: allocation.documentNumber,
        issueDate,
        issuedAt: at,
        issuedByActorId: actor.actorId,
        artifact,
      });

      if (!row) {
        // The document moved between the read and this update. The transaction rolls back, so the
        // NUMBER IS NOT CONSUMED — the property that makes a retry produce the same customer-visible
        // outcome as a first attempt.
        throw new CommercialDocumentError(
          'DOCUMENT_ALREADY_ISSUED',
          'The document was issued or changed while this request was rendering it.',
          { documentId: id, status: document.status },
        );
      }

      const auditWritten = await this.writeAudit(COMMERCIAL_DOCUMENT_ACTIONS.issued, id, actor, {
        oldValue: { status: document.status },
        newValue: {
          status: row.status,
          documentNumber: row.documentNumber,
          pdfSha256: sha256,
          pdfBytes: bytes.byteLength,
        },
      });

      await this.repository.appendEvent(tx, id, {
        fromStatus: document.status,
        toStatus: 'ISSUED',
        actorType: actor.actorType,
        actorId: actor.actorId,
        action: COMMERCIAL_DOCUMENT_ACTIONS.issued,
        note: null,
        platformAuditWritten: auditWritten,
      });

      return { row, auditWritten, allocation };
    });

    this.logger.log(
      {
        stage: 'document.issued',
        documentId: id,
        documentNumber: issued.row.documentNumber,
        sequence: issued.allocation.sequence,
        scope: issued.allocation.scope,
      },
      'Commercial document issued',
    );

    return {
      document: await this.viewOf(issued.row, aggregate.lines, at),
      history: [
        ...aggregate.events.map((event) => this.eventViewOf(event)),
        this.eventViewFor(
          document.status,
          'ISSUED',
          COMMERCIAL_DOCUMENT_ACTIONS.issued,
          actor,
          null,
          at,
          issued.auditWritten,
        ),
      ],
      artifact: await this.artifactLink(issued.row),
    };
  }
  /**
   * SUPERSEDES an issued document with a new version (§5) — the ONLY way an issued document changes.
   *
   * THE OLD ROW IS NOT TOUCHED BEYOND ONE POINTER. `supersedesDocumentId` on the new version and
   * `replacedByDocumentId` on the old one make the chain walkable in both directions, and the old row
   * keeps its number, its amounts and its artifact forever: the PDF a customer holds stays reproducible.
   *
   * IT MAY BE PRICED FROM A NEWER SNAPSHOT. That is the whole reason `estimateId` is an option here: if
   * the price list moved, re-pricing is a re-estimate (8.2) and then a new version priced from it —
   * whereas a replacement with no new snapshot is a copy of the same terms with fresh customer details
   * and a fresh validity window. Either way the new version is a `DRAFT`: it walks the lifecycle again,
   * and only an approved document is issued.
   */
  async replace(
    id: string,
    patch: CommercialDocumentDraftPatch,
    actor: CommercialDocumentActor,
    options: { estimateId?: string } = {},
    at: Date = new Date(),
  ): Promise<CommercialDocumentResponse> {
    const source = await this.requireAggregate(id, actor);
    const document = source.document;

    if (document.documentNumber === null) {
      throw new CommercialDocumentError(
        'DOCUMENT_NOT_ISSUED',
        'This document was never issued, so there is nothing to supersede: edit the draft, or cancel it.',
        { documentId: id, status: document.status },
      );
    }
    if (document.replacedByDocumentId !== null) {
      throw new CommercialDocumentError(
        'DOCUMENT_ALREADY_REPLACED',
        'This document has already been superseded by a newer version.',
        { documentId: id, replacedByDocumentId: document.replacedByDocumentId },
      );
    }
    if (document.status === 'CANCELLED') {
      throw new CommercialDocumentError(
        'DOCUMENT_NOT_EDITABLE',
        'A cancelled document is not a commitment to revise; create a fresh document instead.',
        { documentId: id, status: document.status },
      );
    }

    const snapshot = await this.requireSnapshot(options.estimateId ?? document.estimateId, actor);

    // THE NEW VERSION STARTS FROM THE OLD ONE'S OWN WORDS, overridden field by field by the patch. A
    // replacement that lost the customer's address because the caller only sent a new validity date
    // would be a data-loss bug rather than an edit.
    const draft: CommercialDocumentDraft = {
      documentType: document.documentType,
      customerName: patch.customerName ?? document.customerName,
      customerCompany: patch.customerCompany ?? document.customerCompany,
      customerEmail: patch.customerEmail ?? document.customerEmail,
      customerPhone: patch.customerPhone ?? document.customerPhone,
      customerAddress: patch.customerAddress ?? document.customerAddress,
      customerReference: patch.customerReference ?? document.customerReference,
      notes: patch.notes ?? document.notes,
      ...(patch.validUntil !== undefined ? { validUntil: patch.validUntil } : {}),
    };

    const material = this.materialOf(
      snapshot,
      draft,
      actor,
      at,
      {
        version: document.version + 1,
        rootDocumentId: document.rootDocumentId ?? document.id,
        supersedesDocumentId: document.id,
      },
      // THE TENANT IS INHERITED FROM THE DOCUMENT, not from the snapshot: a version of a tenant's
      // document belongs to that tenant even when the snapshot behind it was a public one.
      document.tenantId,
    );


    const created = await this.repository.transaction(async (tx) => {
      const replacement = await this.repository.createDocument(tx, material.input);
      await this.repository.createLines(tx, replacement.id, material.lines);

      const auditWritten = await this.writeAudit(
        COMMERCIAL_DOCUMENT_ACTIONS.created,
        replacement.id,
        actor,
        {
          newValue: {
            documentType: replacement.documentType,
            version: replacement.version,
            supersedesDocumentId: document.id,
            estimateId: replacement.estimateId,
          },
        },
      );

      await this.repository.appendEvent(tx, replacement.id, {
        fromStatus: null,
        toStatus: 'DRAFT',
        actorType: actor.actorType,
        actorId: actor.actorId,
        action: COMMERCIAL_DOCUMENT_ACTIONS.created,
        note: `Supersedes ${document.documentNumber}`,
        platformAuditWritten: auditWritten,
      });

      // THE POINTER IS THE ONLY COLUMN OF THE OLD DOCUMENT THAT MAY STILL CHANGE, and the freeze trigger
      // permits exactly this one (`replacedByDocumentId`), plus its status, its notes and `updatedAt`.
      await this.repository.markReplaced(tx, document.id, replacement.id);

      const supersededAuditWritten = await this.writeAudit(
        COMMERCIAL_DOCUMENT_ACTIONS.superseded,
        document.id,
        actor,
        {
          newValue: {
            replacedByDocumentId: replacement.id,
            replacementVersion: replacement.version,
          },
        },
      );

      await this.repository.appendEvent(tx, document.id, {
        fromStatus: null,
        toStatus: document.status,
        actorType: actor.actorType,
        actorId: actor.actorId,
        action: COMMERCIAL_DOCUMENT_ACTIONS.superseded,
        note: `Superseded by version ${replacement.version}`,
        platformAuditWritten: supersededAuditWritten,
      });

      this.logger.log(
        {
          stage: 'document.replaced',
          documentId: document.id,
          replacementId: replacement.id,
          version: replacement.version,
        },
        'Commercial document superseded',
      );

      return { replacement, auditWritten };
    });

    return {
      document: await this.viewOf(created.replacement, material.lines, at),
      history: [
        {
          occurredAt: at.toISOString(),
          fromStatus: null,
          toStatus: 'DRAFT',
          action: COMMERCIAL_DOCUMENT_ACTIONS.created,
          actorType: actor.actorType,
          actorId: actor.actorId,
          note: `Supersedes ${document.documentNumber}`,
          platformAuditWritten: created.auditWritten,
        },
      ],
      artifact: await this.artifactLink(created.replacement),
    };
  }

  /**
   * A short-lived signed URL for the stored artifact (§8).
   *
   * THE KEY NEVER LEAVES THE SERVER, the URL is signed by the storage provider, and its lifetime is the
   * configured `pdfUrlTtlSeconds` (300 by default) — long enough to click, short enough that a link
   * pasted into a chat does not become a public document. UNLIKE A READ, A FAILURE HERE IS LOUD: a
   * download the caller cannot perform must not look like a document without an artifact.
   */
  async downloadUrl(
    id: string,
    actor: CommercialDocumentActor,
  ): Promise<{ url: string; expiresInSeconds: number; fileName: string }> {
    const aggregate = await this.requireAggregate(id, actor);
    const document = aggregate.document;

    if (document.documentNumber === null) {
      throw new CommercialDocumentError(
        'DOCUMENT_NOT_ISSUED',
        'This document has not been issued, so there is nothing to download.',
        { documentId: id, status: document.status },
      );
    }
    if (document.pdfObjectKey === null) {
      throw new CommercialDocumentError(
        'PDF_ARTIFACT_MISSING',
        'This document records no stored artifact.',
        { documentId: id, documentNumber: document.documentNumber },
      );
    }

    const expiresInSeconds = COMMERCIAL_LIMITS.pdfUrlTtlSeconds;
    const fileName = `${document.documentNumber}.pdf`;

    try {
      const url = await this.storage.getUrl(document.pdfObjectKey, {
        fileName,
        mimeType: 'application/pdf',
        expirySeconds: expiresInSeconds,
      });
      return { url, expiresInSeconds, fileName };
    } catch (error) {
      this.logger.error(
        { stage: 'artifact.url.failed', documentId: id, reason: reasonOf(error) },
        'Signed download URL could not be produced',
      );
      throw new CommercialDocumentError(
        'PDF_STORAGE_FAILED',
        'The artifact store could not issue a download URL.',
        { documentId: id },
      );
    }
  }


  // -----------------------------------------------------------------------------------------------
  // Scopes and snapshot material — the reads and normalizations every write goes through
  // -----------------------------------------------------------------------------------------------

  private scopeOf(actor: CommercialDocumentActor): TenantScope {
    return { tenantId: actor.tenantId, platformAdmin: actor.platformAdmin };
  }

  /** One document with its lines and its log, or a 404 that proves nothing about what exists (§11). */
  private async requireAggregate(
    id: string,
    actor: CommercialDocumentActor,
  ): Promise<DocumentAggregate> {
    const aggregate = await this.repository.findAggregate(id, this.scopeOf(actor));
    if (!aggregate) {
      throw new CommercialDocumentError('DOCUMENT_NOT_FOUND', 'No such commercial document.', {
        documentId: id,
      });
    }
    return aggregate;
  }

  /**
   * The snapshot behind a document — or a refusal that does NOT confirm whether it exists.
   *
   * WHO MAY DOCUMENT A SNAPSHOT. A tenant's own snapshot, or a `PUBLIC` one: an estimate a visitor
   * produced on the website is exactly the thing a salesperson writes an offer from, and 8.2 already
   * treats a public estimate as readable. Anything else is the same 404 as a missing id, because
   * "this estimate exists but is not yours" is a sentence this API must not say.
   */
  private async requireSnapshot(
    estimateId: string,
    actor: CommercialDocumentActor,
  ): Promise<SnapshotRow> {
    const snapshot = await this.repository.findEstimate(estimateId);
    const ownedByActor =
      snapshot !== null && snapshot.tenantId !== null && snapshot.tenantId === actor.tenantId;
    const documentable =
      snapshot !== null && (actor.platformAdmin || snapshot.source === 'PUBLIC' || ownedByActor);

    if (!snapshot || !documentable) {
      throw new CommercialDocumentError('DOCUMENT_SNAPSHOT_NOT_FOUND', 'No such pricing snapshot.', {
        estimateId,
      });
    }
    return snapshot;
  }

  /**
   * WHO THE NEW DOCUMENT BELONGS TO.
   *
   * A tenant's snapshot produces a document in that tenant — for a platform administrator too, since the
   * offer is the tenant's commercial record. A PUBLIC snapshot has no tenant to inherit, so the document
   * belongs to whoever made the offer: the acting staff member's tenant when there is one, and NO TENANT
   * on the public self-service path. That null is not a wildcard: the repository refuses it as a scope,
   * so a tenant-less document is reachable only by a platform administrator (or by its own id, on the
   * public path this phase adds separately).
   */
  private ownerTenantOf(snapshot: SnapshotRow, actor: CommercialDocumentActor): string | null {
    return snapshot.tenantId ?? actor.tenantId;
  }


  /**
   * Everything a new document row and its lines need, copied from the snapshot ONE TIME.
   *
   * THE VERSIONING IS PASSED IN, NOT DERIVED. Creation passes version 1 with no chain; `replace` passes
   * the source's version + 1 with the source as both the root and the superseded document. Keeping that
   * decision in the caller means a document can never be created with a chain that points nowhere.
   */
  private materialOf(
    snapshot: SnapshotRow,
    draft: CommercialDocumentDraft,
    actor: CommercialDocumentActor,
    at: Date,
    versioning: {
      version: number;
      rootDocumentId: string | null;
      supersedesDocumentId: string | null;
    },
    tenantId: string | null,
  ): { input: CreateDocumentInput; lines: NewLineInput[] } {
    let estimate: EngineResult;
    try {
      // 8.2's OWN READER, and its refusals become this phase's refusals: a snapshot that cannot be read
      // is a 422 naming THIS document's problem, not a 500 carrying the price list's vocabulary (§11).
      estimate = reconstructEstimate(snapshot);
    } catch (error) {
      throw new CommercialDocumentError(
        'DOCUMENT_SNAPSHOT_INVALID',
        'The pricing snapshot could not be read as an estimate.',
        { estimateId: snapshot.id, reason: reasonOf(error) },
      );
    }

    this.assertSnapshotUsable(estimate);

    const lines = estimate.lines.map((line, index) => this.lineOf(line, index + 1));
    const customer = this.customerFields(draft, snapshot.leadReference);

    return {
      lines,
      input: {
        tenantId,
        documentType: draft.documentType,
        estimateId: snapshot.id,
        catalogCode: estimate.catalogCode,
        catalogVersion: estimate.catalogVersion,
        engineVersion: estimate.engineVersion,
        formulaVersion: estimate.formulaVersion,
        currencyCode: estimate.currencyCode,
        currencyScale: estimate.currencyScale,
        contractMonths: estimate.selection.contractMonths,
        recurrence: estimate.selection.recurrence,
        ...customer,
        validUntil: this.resolveValidity(draft.validUntil, at),
        subtotalAmount: estimate.totals.subtotalAmount,
        discountAmount: estimate.totals.discountTotal,
        taxAmount: estimate.totals.taxTotal,
        oneTimeTotal: estimate.totals.oneTimeTotal,
        recurringMonthlyTotal: estimate.totals.monthlyRecurringTotal,
        recurringAnnualTotal: estimate.totals.annualRecurringTotal,
        firstYearTotal: estimate.totals.firstYearTotal,
        taxLinesApplied: this.taxLinesApplied(estimate),
        version: versioning.version,
        rootDocumentId: versioning.rootDocumentId,
        supersedesDocumentId: versioning.supersedesDocumentId,
        createdByActorId: actor.actorId,
      },
    };
  }

  /**
   * The snapshot must be a document-sized fact before it is copied.
   *
   * THE CHECKS MIRROR THE TABLE'S OWN CONSTRAINTS (currency scale 0-4, contract months 1-120, at least one
   * line) rather than trusting them to reject an insert: a 422 that names the field is a far better answer
   * than a 500 from a CHECK constraint, and `maxLines` is a real bound — a document with 10 000 lines
   * would be a memory problem before it was a business problem.
   */
  private assertSnapshotUsable(estimate: EngineResult): void {
    if (!/^[A-Z]{3}$/.test(estimate.currencyCode) || !isScale(estimate.currencyScale)) {
      throw new CommercialDocumentError(
        'DOCUMENT_SNAPSHOT_CURRENCY_INVALID',
        'The pricing snapshot does not carry a usable currency and scale.',
        { currencyCode: estimate.currencyCode, currencyScale: estimate.currencyScale },
      );
    }
    const months = estimate.selection.contractMonths;
    if (!Number.isSafeInteger(months) || months < 1 || months > 120) {
      throw new CommercialDocumentError(
        'DOCUMENT_SNAPSHOT_INVALID',
        'The pricing snapshot does not carry a usable contract length.',
        { contractMonths: months },
      );
    }
    if (estimate.lines.length === 0) {
      throw new CommercialDocumentError(
        'DOCUMENT_SNAPSHOT_INVALID',
        'The pricing snapshot prices no lines, so it cannot become a document.',
        { catalogCode: estimate.catalogCode, catalogVersion: estimate.catalogVersion },
      );
    }
    if (estimate.lines.length > COMMERCIAL_LIMITS.maxLines) {
      throw new CommercialDocumentError(
        'DOCUMENT_LINE_LIMIT_EXCEEDED',
        `A document may hold at most ${COMMERCIAL_LIMITS.maxLines} lines.`,
        { limit: COMMERCIAL_LIMITS.maxLines, lines: estimate.lines.length },
      );
    }
  }

  /** One priced line, copied verbatim onto the document. NOTHING here recomputes `lineTotal`. */
  private lineOf(line: PricedLine, lineNumber: number): NewLineInput {
    return {
      lineNumber,
      refCode: line.refCode,
      kind: line.kind,
      displayName: line.displayName,
      chargeModel: line.chargeModel,
      bucket: line.bucket,
      recurrence: line.recurrence,
      quantity: decimalQuantity(line.quantity),
      unitPrice: line.unitPrice,
      includedUsers: Number.isSafeInteger(line.includedUsers) ? line.includedUsers : 0,
      unitLabel: line.unitLabel,
      lineTotal: line.lineTotal,
    };
  }

  /**
   * HOW MANY TAX LINES THE SNAPSHOT APPLIED, which is the document's only evidence about tax (§10).
   *
   * `applied: false` DOES NOT COUNT. An adjustment the engine considered and refused is not tax the
   * customer was charged, and counting it would turn "no tax treatment configured" into a claimed rate.
   */
  private taxLinesApplied(estimate: EngineResult): number {
    return estimate.adjustments.filter(
      (adjustment) => adjustment.kind === 'TAX' && adjustment.applied,
    ).length;
  }


  /**
   * The customer's own details, bounded and defaulted.
   *
   * THE NAME IS REQUIRED AND EVERYTHING ELSE IS OPTIONAL, and a blank optional field is stored as NULL
   * rather than as an empty string: "not given" and "given as nothing" must not become two different rows
   * that print identically. The reference defaults to the snapshot's own lead reference — the trace back to
   * the enquiry the offer answers — and a salesperson who types their own reference overrides it.
   *
   * THE BOUNDS ARE ENFORCED HERE AS WELL AS IN THE DTO. The DTO is a request gate; this is the domain's own
   * invariant, and a second caller (a future import, a public path) must not be able to write a 4 MB row.
   */
  private customerFields(
    draft: CommercialDocumentDraft,
    defaultReference: string | null,
  ): {
    customerName: string;
    customerCompany: string | null;
    customerEmail: string | null;
    customerPhone: string | null;
    customerAddress: string | null;
    customerReference: string | null;
    notes: string | null;
  } {
    return {
      customerName: requiredText(draft.customerName, COMMERCIAL_LIMITS.maxCustomerName, 'customerName'),
      customerCompany: optionalText(
        draft.customerCompany,
        COMMERCIAL_LIMITS.maxCustomerCompany,
        'customerCompany',
      ),
      customerEmail: optionalText(
        draft.customerEmail,
        COMMERCIAL_LIMITS.maxCustomerEmail,
        'customerEmail',
      ),
      customerPhone: optionalText(
        draft.customerPhone,
        COMMERCIAL_LIMITS.maxCustomerPhone,
        'customerPhone',
      ),
      customerAddress: optionalText(
        draft.customerAddress,
        COMMERCIAL_LIMITS.maxCustomerAddress,
        'customerAddress',
      ),
      customerReference:
        optionalText(
          draft.customerReference,
          COMMERCIAL_LIMITS.maxCustomerReference,
          'customerReference',
        ) ??
        optionalText(defaultReference, COMMERCIAL_LIMITS.maxCustomerReference, 'leadReference'),
      notes: optionalText(draft.notes, COMMERCIAL_LIMITS.maxNotes, 'notes'),
    };
  }


  /**
   * THE VALIDITY WINDOW, and the one ambiguity this phase states out loud.
   *
   * `validUntil` is stored at midnight UTC and is the INSTANT VALIDITY ENDS, not the last day it is valid
   * (the column is a DATE and the lifecycle compares `validUntil <= at`). A document created today with this
   * deployment's default window therefore has exactly that many days of life, the printed date is the day
   * the offer stops being issuable, and `daysRemaining` counts down to it. The alternative reading — "the
   * printed date is the last valid day" — would need a different comparison in the lifecycle, and widening
   * the printed date's meaning without changing that comparison is how a document ends up honoured a day
   * too long. The choice is recorded in the phase report as an open BUSINESS decision.
   */
  private resolveValidity(requested: string | undefined, at: Date): Date {
    const today = startOfUtcDay(at);

    if (requested === undefined) {
      return new Date(today.getTime() + defaultValidityDays() * DAY_MS);
    }

    const parsed = /^\d{4}-\d{2}-\d{2}$/.test(requested)
      ? new Date(`${requested}T00:00:00.000Z`)
      : new Date(Number.NaN);

    if (Number.isNaN(parsed.getTime())) {
      throw new CommercialDocumentError(
        'DOCUMENT_VALIDITY_INVALID',
        'validUntil must be an ISO date (YYYY-MM-DD).',
        { field: 'validUntil' },
      );
    }

    const windowDays = Math.round((parsed.getTime() - today.getTime()) / DAY_MS);
    if (windowDays < COMMERCIAL_LIMITS.minValidityDays) {
      throw new CommercialDocumentError(
        'DOCUMENT_VALIDITY_INVALID',
        'A validity window that has already ended is refused.',
        { field: 'validUntil', minValidityDays: COMMERCIAL_LIMITS.minValidityDays },
      );
    }
    if (windowDays > COMMERCIAL_LIMITS.maxValidityDays) {
      throw new CommercialDocumentError(
        'DOCUMENT_VALIDITY_INVALID',
        `A validity window longer than ${COMMERCIAL_LIMITS.maxValidityDays} days is refused.`,
        { field: 'validUntil', maxValidityDays: COMMERCIAL_LIMITS.maxValidityDays },
      );
    }
    return parsed;
  }

  /** The columns a draft edit may touch, normalized and validated one by one. */
  private patchFields(patch: CommercialDocumentDraftPatch, at: Date): DraftFields {
    const fields: DraftFields = {};

    if (patch.customerName !== undefined) {
      fields.customerName = requiredText(
        patch.customerName,
        COMMERCIAL_LIMITS.maxCustomerName,
        'customerName',
      );
    }
    if (patch.customerCompany !== undefined) {
      fields.customerCompany = optionalText(
        patch.customerCompany,
        COMMERCIAL_LIMITS.maxCustomerCompany,
        'customerCompany',
      );
    }
    if (patch.customerEmail !== undefined) {
      fields.customerEmail = optionalText(
        patch.customerEmail,
        COMMERCIAL_LIMITS.maxCustomerEmail,
        'customerEmail',
      );
    }
    if (patch.customerPhone !== undefined) {
      fields.customerPhone = optionalText(
        patch.customerPhone,
        COMMERCIAL_LIMITS.maxCustomerPhone,
        'customerPhone',
      );
    }
    if (patch.customerAddress !== undefined) {
      fields.customerAddress = optionalText(
        patch.customerAddress,
        COMMERCIAL_LIMITS.maxCustomerAddress,
        'customerAddress',
      );
    }
    if (patch.customerReference !== undefined) {
      fields.customerReference = optionalText(
        patch.customerReference,
        COMMERCIAL_LIMITS.maxCustomerReference,
        'customerReference',
      );
    }
    if (patch.notes !== undefined) {
      fields.notes = optionalText(patch.notes, COMMERCIAL_LIMITS.maxNotes, 'notes');
    }
    if (patch.validUntil !== undefined) {
      fields.validUntil = this.resolveValidity(patch.validUntil, at);
    }

    return fields;
  }

  /**
   * The lifecycle's verdict, as a domain refusal.
   *
   * `canTransition` IS THE ONLY AUTHORITY on whether an edge is permitted (§5), and this is the single place
   * its verdict becomes an exception. The alternative — each method remembering which edges it may write —
   * is how a service and its own table drift apart.
   */
  private assertEdge(
    from: CommercialDocumentStatus,
    to: CommercialDocumentStatus,
    validUntil: Date | null,
    at: Date,
    documentId: string,
  ): void {
    const verdict = canTransition({ from, to, at, validUntil });
    if (verdict.allowed) return;

    throw new CommercialDocumentError(
      verdict.code as CommercialDocumentErrorCode,
      verdict.reason as string,
      { documentId, from, to },
    );
  }


  // -----------------------------------------------------------------------------------------------
  // The response: the view, the log, and the artifact link
  // -----------------------------------------------------------------------------------------------

  /**
   * The document as a reader sees it — built from the STORED row, never from the snapshot and never by
   * touching a price list (§4).
   *
   * THE ONLY EXTRA READ IS THE SUPERSEDED NUMBER, which is a display fact ("this replaces CP-2026-0004")
   * that lives on a DIFFERENT row. Resolving it here keeps the view pure, and a chain whose parent has
   * vanished simply prints nothing rather than failing the read.
   */
  private async viewOf(
    document: DocumentRow,
    lines: readonly StoredDocumentLine[],
    at: Date,
  ): Promise<DocumentView> {
    const supersededDocumentNumber =
      document.supersedesDocumentId === null
        ? null
        : await this.repository.findNumber(document.supersedesDocumentId);

    return buildDocumentView({
      document,
      lines,
      seller: sellerProfile(),
      now: at,
      appliedTaxLines: document.taxLinesApplied,
      supersededDocumentNumber,
    });
  }

  /** A stored event row, as a consumer sees it. The row id and `documentId` are not the consumer's. */
  private eventViewOf(event: {
    fromStatus: CommercialDocumentStatus | null;
    toStatus: CommercialDocumentStatus;
    actorType: CommercialDocumentActorType;
    actorId: string | null;
    action: string;
    note: string | null;
    platformAuditWritten: boolean;
    createdAt: Date;
  }): CommercialDocumentEventView {
    return {
      occurredAt: event.createdAt.toISOString(),
      fromStatus: event.fromStatus,
      toStatus: event.toStatus,
      action: event.action,
      actorType: event.actorType,
      actorId: event.actorId,
      note: event.note,
      platformAuditWritten: event.platformAuditWritten,
    };
  }

  /** The event a write JUST made, in the same shape the stored ones are read back in. */
  private eventViewFor(
    from: CommercialDocumentStatus | null,
    to: CommercialDocumentStatus,
    action: string,
    actor: CommercialDocumentActor,
    note: string | null,
    at: Date,
    platformAuditWritten = false,
  ): CommercialDocumentEventView {
    return {
      occurredAt: at.toISOString(),
      fromStatus: from,
      toStatus: to,
      action,
      actorType: actor.actorType,
      actorId: actor.actorId,
      note,
      platformAuditWritten,
    };
  }

  /**
   * The artifact's download link, or nothing at all.
   *
   * A READ DOES NOT FAIL BECAUSE STORAGE IS UNREACHABLE. Every fact on the document is in the row, and a page
   * an operator can still read is worth more than a 503 — so this returns `url: null` and warns. The DOWNLOAD
   * route is the opposite case (`downloadUrl`): a caller who asked for bytes and cannot have them is refused
   * loudly, because a missing link and a missing document must not look the same.
   */
  private async artifactLink(
    document: DocumentRow,
  ): Promise<CommercialDocumentResponse['artifact']> {
    if (document.pdfObjectKey === null) {
      return { url: null, expiresInSeconds: 0, fileName: null };
    }

    const fileName =
      document.documentNumber === null ? 'draft.pdf' : `${document.documentNumber}.pdf`;
    try {
      const url = await this.storage.getUrl(document.pdfObjectKey, {
        fileName,
        mimeType: 'application/pdf',
        expirySeconds: COMMERCIAL_LIMITS.pdfUrlTtlSeconds,
      });
      return { url, expiresInSeconds: COMMERCIAL_LIMITS.pdfUrlTtlSeconds, fileName };
    } catch (error) {
      this.logger.warn(
        { stage: 'artifact.link.failed', documentId: document.id, reason: reasonOf(error) },
        'Artifact URL could not be signed; answering without it',
      );
      return { url: null, expiresInSeconds: 0, fileName };
    }
  }


  /**
   * The same fact, handed to the platform audit trail (§12).
   *
   * IT NEVER THROWS AND IT NEVER LIES. `AuditService.log` returns the row it wrote or `null` on failure, so
   * the boolean returned here means exactly "the platform has this event" — which is what the append-only
   * event log records in `platformAuditWritten`. The payload carries identifiers and a changed-field list,
   * never an amount and never customer details: §12 asks for no unnecessary sensitive data in an audit row.
   */
  private async writeAudit(
    action: string,
    documentId: string,
    actor: CommercialDocumentActor,
    extra: {
      oldValue?: unknown;
      newValue?: unknown;
      changedFields?: string[];
      reason?: string | null;
    } = {},
  ): Promise<boolean> {
    const context = RequestContextService.get();
    const row = await this.audit.log({
      requestId: context?.requestId ?? 'commercial-document',
      correlationId: context?.correlationId,
      tenantId: actor.tenantId,
      userId: actor.actorId,
      ip: context?.ip,
      userAgent: context?.userAgent,
      action,
      resource: 'commercial_document',
      resourceId: documentId,
      oldValue: extra.oldValue,
      newValue: extra.newValue,
      changedFields: extra.changedFields,
      reason: extra.reason ?? null,
    });
    return row !== null && row !== undefined;
  }

  /**
   * The document, rendered — through the PORT, so this service cannot fetch a URL or run a script (§7).
   *
   * THE RENDERER'S THREE REFUSALS PASS THROUGH UNCHANGED: a missing font, an unavailable engine and a failed
   * render are all "no bytes", and a caller must never receive a partially rendered page. Anything ELSE the
   * implementation throws is mapped to `PDF_RENDER_FAILED`, because an unclassified failure that reached the
   * client as a bare 500 with no code is exactly the answer §11 forbids.
   */
  private async render(view: DocumentView, fontWoff2Path: string): Promise<Buffer> {
    const template = buildCommercialDocumentTemplate(view);

    try {
      return await this.renderer.render({
        html: template.html,
        footerHtml: template.footerHtml,
        fontWoff2Path,
      });
    } catch (error) {
      if (isCommercialDocumentError(error)) throw error;

      this.logger.error(
        { stage: 'pdf.render.failed', documentId: view.documentId, reason: reasonOf(error) },
        'PDF rendering failed',
      );
      throw new CommercialDocumentError(
        'PDF_RENDER_FAILED',
        'The document could not be rendered as a PDF.',
        { documentId: view.documentId },
      );
    }
  }

  /**
   * THE FONT IS FOUND OR ISSUANCE IS REFUSED (§7).
   *
   * A Persian document rendered without a Persian font is not a worse document, it is an unreadable one, so
   * this is a refusal (`503 PDF_FONT_NOT_CONFIGURED`) rather than a degradation — and it is asked BEFORE the
   * transaction, so the refusal consumes no document number.
   */
  private resolveFontPath(): string {
    const candidates = pdfFontCandidatePaths();
    const found = candidates.find((candidate) => existsSync(candidate));

    if (!found) {
      throw new CommercialDocumentError(
        'PDF_FONT_NOT_CONFIGURED',
        'No Persian font is configured for PDF rendering.',
        { candidates },
      );
    }
    return found;
  }

  /**
   * Where the artifact lives, and why the key says what it says.
   *
   * THE TENANT IS THE FIRST PATH SEGMENT, so a bucket policy on `commercial-documents/<tenant>/` is
   * expressible without knowing anything about the documents. THE DOCUMENT ID COMES NEXT, so every version of
   * one offer sits together, and THE KEY ENDS WITH THE CONTENT'S OWN HASH — which makes the key idempotent:
   * the same bytes can only ever be written to one key, so a retried issuance overwrites its own object
   * instead of accumulating a second copy of the same PDF.
   */
  private artifactKey(document: DocumentRow, sha256: string): string {
    const tenant = document.tenantId ?? 'platform';
    return `commercial-documents/${tenant}/${document.id}/v${document.version}-${sha256.slice(0, 16)}.pdf`;
  }
}


// -------------------------------------------------------------------------------------------------
// The pieces the class above is assembled from — module level, so they are pure and directly testable
// -------------------------------------------------------------------------------------------------

/** The one day-length every date calculation here uses. UTC midnight arithmetic, so no DST surprise. */
const DAY_MS = 24 * 60 * 60 * 1000;

/** The columns a draft edit may touch — the repository's own patch shape, named once. */
type DraftFields = Partial<
  Pick<
    CreateDocumentInput,
    | 'customerName'
    | 'customerCompany'
    | 'customerEmail'
    | 'customerPhone'
    | 'customerAddress'
    | 'customerReference'
    | 'notes'
    | 'validUntil'
  >
>;

/** Midnight UTC of the day `at` falls in — the granularity a DATE column stores. */
function startOfUtcDay(at: Date): Date {
  return new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));
}

/** A currency's scale, as the table's own CHECK defines it (0-4). */
function isScale(scale: number): boolean {
  return Number.isSafeInteger(scale) && scale >= 0 && scale <= 4;
}

/**
 * A quantity, as the DECIMAL(18,4) column can hold it.
 *
 * THE ENGINE COMPUTES WITH NUMBERS and the document stores decimals, so this is a conversion rather than a
 * rounding: a value that is not positive is a snapshot this phase refuses (the table's CHECK would refuse it
 * too, with a worse message), and a fractional value longer than the column's scale is rounded ONCE, here,
 * where the reason is visible.
 */
function decimalQuantity(quantity: number): string {
  if (!Number.isFinite(quantity) || quantity <= 0) {
    throw new CommercialDocumentError(
      'DOCUMENT_SNAPSHOT_INVALID',
      'The pricing snapshot contains a line with a non-positive quantity.',
      { quantity },
    );
  }
  if (Number.isInteger(quantity)) return String(quantity);
  return quantity.toFixed(4).replace(/0+$/, '').replace(/\.$/, '');
}

/** A required, trimmed, bounded text field. The code is the customer/completeness code by design: the
 *  name is the one field without which there is no document to address. */
function requiredText(value: unknown, limit: number, field: string): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (text.length === 0) {
    throw new CommercialDocumentError('DOCUMENT_CUSTOMER_INCOMPLETE', `${field} is required.`, {
      field,
    });
  }
  if (text.length > limit) {
    throw new CommercialDocumentError(
      'DOCUMENT_CUSTOMER_INCOMPLETE',
      `${field} is longer than ${limit} characters.`,
      { field, limit },
    );
  }
  return text;
}

/**
 * An optional, trimmed, bounded text field: empty becomes NULL.
 *
 * `DOCUMENT_CUSTOMER_INCOMPLETE` is reused for `notes` as well, and the reason is the code list itself: this
 * phase's refusal vocabulary groups "the document's own content" under a small set of codes, and adding a
 * `DOCUMENT_NOTES_TOO_LONG` would be a new code whose only job is a length. The DTO refuses an oversized
 * body first; this is the domain's own second gate.
 */
function optionalText(value: unknown, limit: number, field: string): string | null {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  if (text.length === 0) return null;
  if (text.length > limit) {
    throw new CommercialDocumentError(
      'DOCUMENT_CUSTOMER_INCOMPLETE',
      `${field} is longer than ${limit} characters.`,
      { field, limit },
    );
  }
  return text;
}

/** A failure's message, for a log line — never the failure itself, which may carry a connection string. */
function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

