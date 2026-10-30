import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import type {
  CommercialDocument,
  CommercialDocumentEvent,
  CommercialDocumentLine,
  Prisma,
} from '../generated/core-client';
import {
  COMMERCIAL_LIMITS,
  documentNumberPrefix,
  formatDocumentNumber,
  numberingScope,
  type CommercialDocumentActorType,
  type CommercialDocumentStatus,
  type CommercialDocumentType,
} from './commercial-document.constants';
import { CommercialDocumentError } from './commercial-document.errors';
import type { StoredEstimateRow } from '../pricing/pricing-snapshot';
import type { StoredDocumentLine, StoredDocumentRow } from './commercial-document.view';

/**
 * PHASE 8.4 §6/§12: the persistence boundary — the only file in this domain that speaks Prisma.
 *
 * WHY THE DOMAIN NEEDS ONE. The lifecycle (`commercial-document.lifecycle.ts`) is pure and the view
 * (`commercial-document.view.ts`) is pure, and both are tested without a database. If the SERVICE
 * called Prisma directly, every service test would need a database and the tests that guard the money
 * — "an issued document cannot be re-issued", "a storage failure leaves no half-issued document" —
 * would be the slowest to run and the first to be skipped. This file is where the untestable part is
 * deliberately quarantined: a narrow, boring set of statements with no policy in them.
 *
 * WHAT POLICY IS *NOT* HERE: no transition legality (`assertTransition` is the service's), no
 * authorization, no numbering FORMAT decision (the pure helpers decide it), no error mapping for HTTP.
 * This file reports what the database did; the service decides what it means.
 *
 * TWO STATEMENTS IN THIS FILE ARE THE PHASE'S CONCURRENCY CONTRACT, and both are marked where they
 * are written: `allocateDocumentNumber` (one atomic upsert-and-increment with `RETURNING`) and
 * `transition` (a conditional UPDATE whose WHERE clause names the state it expects).
 */

/** The tenant scope a caller may read in. `platformAdmin` is decided by the CALLER's role, never by
 *  a request body (§11); the service translates the caller's context into this. */
export interface TenantScope {
  tenantId: string | null;
  platformAdmin: boolean;
}

export interface CreateDocumentInput {
  tenantId: string | null;
  documentType: CommercialDocumentType;
  estimateId: string;
  catalogCode: string;
  catalogVersion: number;
  engineVersion: string;
  formulaVersion: string;
  currencyCode: string;
  currencyScale: number;
  contractMonths: number;
  recurrence: 'NONE' | 'MONTHLY' | 'ANNUAL';
  customerName: string;
  customerCompany: string | null;
  customerEmail: string | null;
  customerPhone: string | null;
  customerAddress: string | null;
  customerReference: string | null;
  notes: string | null;
  validUntil: Date;
  subtotalAmount: string;
  discountAmount: string;
  taxAmount: string;
  oneTimeTotal: string;
  recurringMonthlyTotal: string;
  recurringAnnualTotal: string;
  firstYearTotal: string;
  taxLinesApplied: number;
  version: number;
  rootDocumentId: string | null;
  supersedesDocumentId: string | null;
  createdByActorId: string | null;
}

export interface NewLineInput {
  lineNumber: number;
  refCode: string;
  kind: string;
  displayName: string;
  chargeModel: string;
  bucket: 'ONE_TIME' | 'RECURRING';
  recurrence: 'NONE' | 'MONTHLY' | 'ANNUAL';
  quantity: string;
  unitPrice: string;
  includedUsers: number;
  unitLabel: string | null;
  lineTotal: string;
}

export interface NewEventInput {
  fromStatus: CommercialDocumentStatus | null;
  toStatus: CommercialDocumentStatus;
  actorType: CommercialDocumentActorType;
  actorId: string | null;
  action: string;
  note: string | null;
  platformAuditWritten: boolean;
}

/**
 * The snapshot row as READ: 8.2's own reader shape, plus the two facts the copy needs from the ROW
 * rather than from the snapshot's contents.
 *
 * `tenantId` DECIDES WHICH DOCUMENTS MAY BE BUILT FROM IT. A tenant's snapshot can be documented by
 * that tenant; a `PUBLIC` one has no tenant at all, and the document it produces belongs to whoever
 * made the offer (`§11`). `leadReference` is the snapshot's own trace back to the enquiry 8.1 recorded,
 * and is used as the document's reference unless the salesperson typed their own.
 */
export interface SnapshotRow extends StoredEstimateRow {
  tenantId: string | null;
  leadReference: string | null;
}

export interface ArtifactInput {
  objectKey: string;
  sha256: string;
  bytes: number;
  rendererVersion: string;
  generatedAt: Date;
}

/**
 * The document row as this boundary hands it over: the VIEW's own shape, plus the one column the view takes
 * as an argument instead of reading (how many tax lines the snapshot applied).
 *
 * THE DECIMAL COLUMNS ARRIVE AS EXACT STRINGS, not as `Prisma.Decimal`. That conversion is made HERE because
 * this is the only file that knows Prisma — the service, the view and the template above it work in strings,
 * and `Decimal` reaching the template would make the printed amounts depend on a library's `toString()`.
 */
export type DocumentRow = StoredDocumentRow & { taxLinesApplied: number };

/** A document with everything a view needs, in one read, already decoded. */
export interface DocumentAggregate {
  document: DocumentRow;
  lines: StoredDocumentLine[];
  events: CommercialDocumentEvent[];
}

@Injectable()
export class CommercialDocumentRepository {
  private readonly logger = new Logger(CommercialDocumentRepository.name);

  constructor(private readonly prisma: PrismaService) {}

  // -----------------------------------------------------------------------------------------------
  // Reads
  // -----------------------------------------------------------------------------------------------

  /**
   * The pricing snapshot a document is COPIED from, in one read.
   *
   * WHY THE WHOLE SNAPSHOT ROW AND NOT A TOTAL. §4 makes the document a COPY rather than a view: at
   * creation the lines, the amounts, the currency, the contract length and the versions are written
   * once, from this row, and afterwards the document never re-reads the snapshot to know what it says.
   * A narrower read would force the service back to this table (or, worse, to the price list) to fill a
   * column it should have copied, so the read carries exactly the columns the copy names. The totals
   * are 8.2's reader shape, decoded by 8.2's own `reconstructEstimate` rather than by a second
   * derivation here.
   *
   * THE TAX COUNT IS NOT A COLUMN. `taxLinesApplied` is derived by the SERVICE from `adjustments`,
   * because `0` is the only evidence that distinguishes "no tax treatment was configured" from "a rate
   * of zero was applied" — a distinction the document prints (`TAX_TREATMENT_NOT_CONFIGURED`).
   */
  async findEstimate(estimateId: string): Promise<SnapshotRow | null> {
    return this.prisma.pricingEstimate.findUnique({
      where: { id: estimateId },
      select: {
        id: true,
        source: true,
        tenantId: true,
        leadReference: true,
        catalogCode: true,
        catalogVersion: true,
        catalogVersionId: true,
        currencyCode: true,
        currencyScale: true,
        roundingMode: true,
        engineVersion: true,
        formulaVersion: true,
        input: true,
        lines: true,
        adjustments: true,
        assumptions: true,
        subtotalAmount: true,
        discountAmount: true,
        taxAmount: true,
        oneTimeTotal: true,
        recurringMonthlyTotal: true,
        recurringAnnualTotal: true,
        firstYearTotal: true,
        createdAt: true,
      },
    });
  }

  /** One document with its lines and its event log, scoped. A row outside the scope reads as ABSENT. */
  async findAggregate(id: string, scope: TenantScope): Promise<DocumentAggregate | null> {
    const document = await this.prisma.commercialDocument.findFirst({
      where: { id, ...this.scopeWhere(scope) },
      include: {
        lines: { orderBy: { lineNumber: 'asc' } },
        events: { orderBy: { createdAt: 'asc' } },
      },
    });
    if (!document) return null;

    const { lines, events, ...rest } = document;
    return {
      document: this.documentRow(rest),
      lines: lines.map((line) => this.lineRow(line)),
      events,
    };
  }

  /** The list an operator reads: the scope's documents, newest first. */
  async list(
    scope: TenantScope,
    query: {
      status?: CommercialDocumentStatus;
      documentType?: CommercialDocumentType;
      limit?: number;
    },
  ) {
    const take = Math.min(query.limit ?? 25, 100);
    const rows = await this.prisma.commercialDocument.findMany({
      where: {
        ...this.scopeWhere(scope),
        ...(query.status ? { status: query.status } : {}),
        ...(query.documentType ? { documentType: query.documentType } : {}),
      },
      orderBy: { createdAt: 'desc' },
      take,
      select: {
        id: true,
        documentType: true,
        status: true,
        documentNumber: true,
        version: true,
        customerName: true,
        customerCompany: true,
        currencyCode: true,
        oneTimeTotal: true,
        recurringMonthlyTotal: true,
        firstYearTotal: true,
        validUntil: true,
        issueDate: true,
        pdfObjectKey: true,
        createdAt: true,
      },
    });
    // The amounts are handed over as exact strings, exactly as in `documentRow`.
    return {
      items: rows.map((row) => ({
        ...row,
        oneTimeTotal: this.decimalString(row.oneTimeTotal),
        recurringMonthlyTotal: this.decimalString(row.recurringMonthlyTotal),
        firstYearTotal: this.decimalString(row.firstYearTotal),
      })),
      hasMore: rows.length === take,
    };
  }

  /** The number of the document a replacement replaced — the read half of "a chain, not an edit". */
  async findNumber(documentId: string): Promise<string | null> {
    const row = await this.prisma.commercialDocument.findUnique({
      where: { id: documentId },
      select: { documentNumber: true },
    });
    return row?.documentNumber ?? null;
  }

  // -----------------------------------------------------------------------------------------------
  // Writes — every one of them takes the transaction the SERVICE opened
  // -----------------------------------------------------------------------------------------------

  async createDocument(tx: Tx, input: CreateDocumentInput): Promise<DocumentRow> {
    return this.documentRow(await tx.commercialDocument.create({ data: this.documentData(input) }));
  }

  /** The lines, written once, in the same transaction as the document they belong to. */
  async createLines(tx: Tx, documentId: string, lines: readonly NewLineInput[]): Promise<number> {
    if (lines.length === 0) return 0;
    if (lines.length > COMMERCIAL_LIMITS.maxLines) {
      // A guard rather than a hope: the limit is enforced in the DTO as well, and `createMany` on a
      // 10 000-row array would be a memory problem before it was a business problem.
      throw new CommercialDocumentError(
        'DOCUMENT_LINE_LIMIT_EXCEEDED',
        `A document may hold at most ${COMMERCIAL_LIMITS.maxLines} lines.`,
        { limit: COMMERCIAL_LIMITS.maxLines },
      );
    }

    const result = await tx.commercialDocumentLine.createMany({
      data: lines.map((line) => ({ ...line, documentId })),
    });
    return result.count;
  }

  /** The event log entry. Append-only by trigger: nothing in this domain updates or deletes one. */
  async appendEvent(tx: Tx, documentId: string, event: NewEventInput): Promise<void> {
    await tx.commercialDocumentEvent.create({ data: { ...event, documentId } });
  }

  /**
   * ALLOCATES THE NEXT DOCUMENT NUMBER — the phase's first concurrency contract (§6).
   *
   * ONE STATEMENT, AND IT IS ATOMIC. `INSERT ... ON CONFLICT DO UPDATE` takes the row lock itself, so
   * two concurrent issuances are SERIALISED BY THE DATABASE rather than by an application check: the
   * second waits for the first to commit and then increments the value the first committed.
   * `RETURNING` hands back the number THIS transaction owns, so there is no window between "read the
   * counter" and "write the counter" for another writer to slip into.
   *
   * WHY NOT `SELECT ... FOR UPDATE` FOLLOWED BY AN UPDATE. The same lock with an extra round-trip and
   * an extra failure mode (a transaction that read the row and then failed still holds the lock). The
   * upsert also answers "the very first document of a type and year" in the same statement — no
   * seeding step, and therefore no race on the seeding itself.
   *
   * WHY THE COUNTER IS NOT `COUNT(*) + 1`: a count is a DIFFERENT FACT from an allocation. Deleting a
   * draft, or an archival policy, would make the count revisit a number a customer already holds a PDF
   * of. `lastNumber` only ever increases, so §6's "never reuse a number" is a property of the ROW
   * rather than of the query.
   */
  async allocateDocumentNumber(
    tx: Tx,
    documentType: CommercialDocumentType,
    at: Date,
  ): Promise<{ documentNumber: string; sequence: number; scope: string }> {
    const year = at.getUTCFullYear();
    const scope = numberingScope(documentType, year);

    let rows: Array<{ lastNumber: number }>;
    try {
      rows = await tx.$queryRaw<Array<{ lastNumber: number }>>`
        INSERT INTO "CommercialDocumentNumberSequence" ("scope", "lastNumber", "updatedAt")
        VALUES (${scope}, 1, now())
        ON CONFLICT ("scope")
        DO UPDATE SET "lastNumber" = "CommercialDocumentNumberSequence"."lastNumber" + 1,
                      "updatedAt" = now()
        RETURNING "lastNumber"
      `;
    } catch (error) {
      this.logger.error(
        {
          stage: 'numbering.allocate.failed',
          scope,
          reason: error instanceof Error ? error.message : 'unknown',
        },
        'Document number allocation failed',
      );
      // NOT a conflict and NOT the caller's fault: the counter could not be advanced, so issuance
      // must stop and the caller is told it may retry (`503`).
      throw new CommercialDocumentError(
        'DOCUMENT_NUMBER_ALLOCATION_FAILED',
        'The document number counter could not be advanced.',
      );
    }

    const lastNumber = rows[0]?.lastNumber;
    if (typeof lastNumber !== 'number' || !Number.isSafeInteger(lastNumber) || lastNumber < 1) {
      throw new CommercialDocumentError(
        'DOCUMENT_NUMBER_ALLOCATION_FAILED',
        'The document number counter returned no usable value.',
      );
    }

    return {
      documentNumber: formatDocumentNumber(documentNumberPrefix(documentType), year, lastNumber),
      sequence: lastNumber,
      scope,
    };
  }

  /**
   * TRANSITIONS AN EXISTING DOCUMENT — the phase's second concurrency contract (§6).
   *
   * THE WHERE CLAUSE NAMES THE STATE IT EXPECTS (`from`), which makes this compare-and-set rather
   * than read-then-write: if another request already moved the document, zero rows change and this
   * returns `null`, which the service reports as a conflict. Without that clause, two concurrent
   * `approve` calls would both "succeed" and the event log would record one approval twice.
   *
   * `documentNumber` IS PASSED ONLY BY ISSUANCE, and only once. It is set in the SAME statement that
   * sets `status = ISSUED` and `issueDate`, which is what makes the table's issued-consistency CHECK
   * constraint meaningful: the row can never be observed numbered-but-not-issued or the reverse.
   *
   * WHY THE ARTIFACT IS A FIELD OF THIS METHOD AND NOT A SECOND UPDATE. The table's
   * `CommercialDocument_issued_consistency` CHECK requires a row in `ISSUED` to have a number, an
   * issue date AND a non-null `pdfObjectKey`/`pdfSha256` — checked after every statement, and CHECK
   * constraints cannot be deferred. So there is no moment at which an issued row may exist without its
   * artifact: a first UPDATE that issues and a second that attaches would be refused by the database
   * between the two, and after the first the freeze trigger refuses the artifact columns anyway (it
   * protects `pdfObjectKey`, `pdfSha256`, `pdfBytes`, `pdfGeneratedAt` and `pdfRendererVersion` on
   * every issued row). Issuance therefore writes the number, the dates and the artifact in ONE
   * statement — which is also what makes the rollback story true: if the render or the upload fails,
   * nothing was written at all, including the number.
   */
  async transition(
    tx: Tx,
    id: string,
    from: CommercialDocumentStatus,
    to: CommercialDocumentStatus,
    fields: {
      documentNumber?: string;
      issueDate?: Date | null;
      issuedAt?: Date | null;
      approvedByActorId?: string | null;
      issuedByActorId?: string | null;
      validUntil?: Date;
      notes?: string | null;
      /** The rendered artifact. Present ONLY for issuance — see the note above. */
      artifact?: ArtifactInput;
    },
  ): Promise<DocumentRow | null> {
    const artifact = fields.artifact;
    const updated = await tx.commercialDocument.updateMany({
      where: { id, status: from },
      data: {
        status: to,
        ...(fields.documentNumber !== undefined ? { documentNumber: fields.documentNumber } : {}),
        ...(fields.issueDate !== undefined ? { issueDate: fields.issueDate } : {}),
        ...(fields.issuedAt !== undefined ? { issuedAt: fields.issuedAt } : {}),
        ...(fields.approvedByActorId !== undefined
          ? { approvedByActorId: fields.approvedByActorId }
          : {}),
        ...(fields.issuedByActorId !== undefined ? { issuedByActorId: fields.issuedByActorId } : {}),
        ...(fields.validUntil !== undefined ? { validUntil: fields.validUntil } : {}),
        ...(fields.notes !== undefined ? { notes: fields.notes } : {}),
        ...(artifact
          ? {
              pdfObjectKey: artifact.objectKey,
              pdfSha256: artifact.sha256,
              pdfBytes: artifact.bytes,
              pdfGeneratedAt: artifact.generatedAt,
              pdfRendererVersion: artifact.rendererVersion,
            }
          : {}),
      },
    });

    if (updated.count === 0) return null;
    return this.decodeFind(await tx.commercialDocument.findUnique({ where: { id } }));
  }

  /**
   * Marks the OLD document as replaced. Unlike every other column, this one IS mutable on an issued
   * row — by design (§5): the replacement chain has to be walkable in both directions, and pointing
   * forward is the only thing that can be learnt after the old document was frozen.
   */
  async markReplaced(tx: Tx, id: string, replacementId: string): Promise<void> {
    await tx.commercialDocument.update({
      where: { id },
      data: { replacedByDocumentId: replacementId },
    });
  }

  /**
   * A transaction with the timeout this domain needs. Opened by the SERVICE, so a document and its
   * lines, its event and its number are one unit of work — and so a storage failure inside issuance
   * rolls back the number too (the counter row is in the same transaction as the document).
   */
  async transaction<T>(work: (tx: Tx) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(work, { timeout: 30_000 });
  }

  /**
   * The DRAFT-only edit. `status: 'DRAFT'` sits in the WHERE clause rather than in a service-level
   * `if (status !== 'DRAFT')`, so this cannot be reached for any other state even if a future caller
   * forgets — and `version` is never touched, because an edit is not a new version (§5).
   */
  async updateDraft(
    tx: Tx,
    id: string,
    patch: Partial<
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
    >,
  ): Promise<DocumentRow | null> {
    const updated = await tx.commercialDocument.updateMany({
      where: { id, status: 'DRAFT' },
      data: patch,
    });
    if (updated.count === 0) return null;
    return this.decodeFind(await tx.commercialDocument.findUnique({ where: { id } }));
  }

  // -----------------------------------------------------------------------------------------------
  // Scope + insert shape
  // -----------------------------------------------------------------------------------------------

  /**
   * The scope predicate. A platform administrator reads across tenants; every other caller reads its
   * own tenant and nothing else — and because the predicate is built HERE, a controller cannot forget
   * it, and a new read method cannot accidentally ship unscoped.
   *
   * A NULL `tenantId` ON THE CALLER IS A REFUSAL RATHER THAN A MATCH-ALL. `'__no_tenant__'` is not a
   * value any tenant can hold, so the query matches nothing. The alternative — returning
   * `{ tenantId: null }` — would match documents created by a platform administrator against a public
   * snapshot, i.e. exactly the documents a tenant-less caller must not see.
   */
  // -----------------------------------------------------------------------------------------------
  // Decoding: what the DATABASE hands back, as what the domain above works with
  // -----------------------------------------------------------------------------------------------

  /**
   * A DECIMAL column as the exact string the rest of this phase works with.
   *
   * `String(value)` IS THE CONVERSION, and it is deliberately not a formatter: `Prisma.Decimal` stringifies
   * exactly (no float ever appears), and formatting — grouping, scaling, a currency symbol — belongs to the
   * VIEW, where the currency's scale is known. 8.2's `amountString` is NOT used here for the same reason the
   * error vocabularies are kept apart: it validates and can refuse, and a read of a document must not be able
   * to throw the price list's vocabulary (§11).
   */
  private decimalString(value: unknown): string {
    return value === null || value === undefined ? '0' : String(value);
  }

  /** The document row, decoded. The spread is safe: the VIEW reads named fields and never the whole row. */
  private documentRow(row: CommercialDocument): DocumentRow {
    return {
      ...row,
      subtotalAmount: this.decimalString(row.subtotalAmount),
      discountAmount: this.decimalString(row.discountAmount),
      taxAmount: this.decimalString(row.taxAmount),
      oneTimeTotal: this.decimalString(row.oneTimeTotal),
      recurringMonthlyTotal: this.decimalString(row.recurringMonthlyTotal),
      recurringAnnualTotal: this.decimalString(row.recurringAnnualTotal),
      firstYearTotal: this.decimalString(row.firstYearTotal),
    };
  }

  /**
   * A line row, decoded — including the two columns the table types as TEXT but the view types as the TWO
   * buckets and the THREE recurrences the table's own CHECK constraints allow. The narrowing is stated here
   * rather than cast away: a row that somehow held a third value reads as the conservative one instead of
   * being printed as a bucket that does not exist.
   */
  private lineRow(line: CommercialDocumentLine): StoredDocumentLine {
    return {
      lineNumber: line.lineNumber,
      refCode: line.refCode,
      kind: line.kind,
      displayName: line.displayName,
      chargeModel: line.chargeModel,
      bucket: line.bucket === 'RECURRING' ? 'RECURRING' : 'ONE_TIME',
      recurrence:
        line.recurrence === 'MONTHLY' || line.recurrence === 'ANNUAL' ? line.recurrence : 'NONE',
      quantity: this.decimalString(line.quantity),
      unitPrice: this.decimalString(line.unitPrice),
      includedUsers: line.includedUsers,
      unitLabel: line.unitLabel,
      lineTotal: this.decimalString(line.lineTotal),
    };
  }

  /** The row a conditional UPDATE re-read, or `null` when that update matched no row. */
  private decodeFind(row: CommercialDocument | null): DocumentRow | null {
    return row === null ? null : this.documentRow(row);
  }

  private scopeWhere(scope: TenantScope): Prisma.CommercialDocumentWhereInput {
    if (scope.platformAdmin) return {};
    if (scope.tenantId === null) return { tenantId: '__no_tenant__' };
    return { tenantId: scope.tenantId };
  }

  /**
   * The insert shape, in one place, so `createDocument` and its spec cannot drift apart. Written as
   * `Unchecked` because `tenantId` is nullable: a document built from a public snapshot has no tenant.
   */
  private documentData(input: CreateDocumentInput): Prisma.CommercialDocumentUncheckedCreateInput {
    return {
      tenantId: input.tenantId,
      documentType: input.documentType,
      estimateId: input.estimateId,
      catalogCode: input.catalogCode,
      catalogVersion: input.catalogVersion,
      engineVersion: input.engineVersion,
      formulaVersion: input.formulaVersion,
      currencyCode: input.currencyCode,
      currencyScale: input.currencyScale,
      contractMonths: input.contractMonths,
      recurrence: input.recurrence,
      customerName: input.customerName,
      customerCompany: input.customerCompany,
      customerEmail: input.customerEmail,
      customerPhone: input.customerPhone,
      customerAddress: input.customerAddress,
      customerReference: input.customerReference,
      notes: input.notes,
      validUntil: input.validUntil,
      subtotalAmount: input.subtotalAmount,
      discountAmount: input.discountAmount,
      taxAmount: input.taxAmount,
      oneTimeTotal: input.oneTimeTotal,
      recurringMonthlyTotal: input.recurringMonthlyTotal,
      recurringAnnualTotal: input.recurringAnnualTotal,
      firstYearTotal: input.firstYearTotal,
      taxLinesApplied: input.taxLinesApplied,
      version: input.version,
      rootDocumentId: input.rootDocumentId,
      supersedesDocumentId: input.supersedesDocumentId,
      createdByActorId: input.createdByActorId,
    };
  }
}

export type Tx = Prisma.TransactionClient;
