import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { LetterStatus, Prisma } from '../../generated/correspondence-client';
import { PermissionService } from '../../auth/rbac/services/permission.service';
import { Permissions } from '../../auth/rbac/constants/permissions';
import { RequestContextService } from '../../common/request-context.service';
import {
  MAX_SEARCH_PROJECTION_BATCH,
  MAX_SEARCH_RESULT_TITLE_LENGTH,
  MAX_SEARCH_SNIPPET_FIELD_LENGTH,
  SEARCH_SOURCE_PORT,
  type RegisteredSearchSource,
  type SearchProjectionRecord,
  type SearchSourceActorContext,
  type SearchSourceAdapter,
  type SearchSourceAuthorizationRequest,
  type SearchSourceAuthorizationResult,
  type SearchSourceAuthorizedEntry,
  type SearchSourceDescriptor,
  type SearchSourcePort,
  type SearchWeightClass,
} from '../../platform/search-source/search-source.contract';
import { extractLetterBodyText, planLetterSearchChunks } from './letter-body-text';
import { letterAttachmentSearchText } from './letter-attachment-name';
import {
  ATTACHMENT_CONTENT_READ_TIMEOUT_MS,
  ATTACHMENT_CONTENT_SKIP_REASONS,
  attachmentContentByteCeiling,
  attachmentContentEligibility,
  extractAttachmentContent,
  type AttachmentContentSkipReason,
} from './attachment-text-extraction';
import {
  MAX_ATTACHMENT_CONTENT_CHUNKS,
  letterAttachmentPassageId,
  letterAttachmentPassageIds,
  letterChunkEntityId,
  letterChunkRemovalIds,
  letterContentPassageId,
  letterContentRemovalIds,
  letterContentRemovalIdsFor,
  parseLetterPassageId,
} from './letter-search-passages';
import { CorrespondencePrismaService } from './database/correspondence-prisma.service';
import { activeVisibleLetterWhere, type CorrScope } from './correspondence-visibility';
import {
  IStorageProvider,
  StorageObjectMissingError,
  StorageObjectTooLargeError,
  StorageReadTimeoutError,
} from '../../storage/i-storage.provider';

/**
 * PHASE SEARCH-CORRESPONDENCE-1 delivered this source over METADATA only. PHASE
 * SEARCH-CORRESPONDENCE-2 extends it - the source key, the registry entry, the route, the four metadata
 * fields, the availability behaviour and the authorization rule are all unchanged - to index the READABLE
 * TEXT OF THE LETTER BODY as well, so a phrase that appears only inside a letter can find it.
 *
 * THE PRIVACY BOUNDARY THIS SOURCE MUST NEVER BREAK
 * -------------------------------------------------
 * A letter's CONTENT is the reason it exists, and Global Search is the broadest surface this module has
 * ever been put behind. Widening the projection to the body was therefore decided by MEASURING the
 * module's own read rule, not by assuming that metadata visibility implies content visibility:
 *
 *   * `GET /correspondence/:id/content` returns `bodyHtml` after `resolveViewerEdge`, whose four edges -
 *     sender, recipient (TO/CC/BCC), referral target, and tenant manager (ordinary letters, plus
 *     confidential ones only with `correspondence.confidential.read`) - are EXACTLY the branches of
 *     `visibleLetterWhere`. `activeVisibleLetterWhere` adds `deletedAt: null`, so this source's predicate
 *     is a SUBSET of the content-read rule: every actor who can retrieve a letter through this adapter can
 *     already read its whole body on the letter's own page.
 *   * the module's own lists already return a body EXCERPT (`excerpt: stripHtmlExcerpt(row.bodyHtml)`) to
 *     exactly the same callers, which is independent evidence that body text and metadata share ONE
 *     visibility rule in this domain and that no "metadata-only" audience exists to protect.
 *
 * What was excluded and is now INCLUDED, and by exactly the same test: an attachment's DISPLAY FILE NAME. PHASE
 * SEARCH-CORRESPONDENCE-3 added it because the module already shows that field, to exactly this audience —
 * `GET /correspondence/:id/attachments` returns `fileName` under the letter's own predicate, and the module's
 * list projections have always carried `firstAttachment.fileName` — so indexing it discloses nothing new. The
 * FILE ITSELF is still not read, not downloaded and not parsed: `LetterAttachment.storageKey` is not selected,
 * and no byte of any attachment reaches this adapter. What remains excluded, by construction: OCR text and any
 * extracted file CONTENT (there is no extractor), recipient and referral identities (who a letter was
 * addressed to is need-to-know data, BCC most of all), referral instructions, tracking metadata, signatures,
 * `sendKey`, `lastSendError`, `senderId`, `tenantId` and every timestamp except the one display date, the
 * attachment's own MIME type, size, checksum, uploader and storage path, and (for `LetterTempAttachment`, which
 * has no parent letter at all) every temporary upload. `classification` and `urgency` stay unindexed: both are
 * visible on the letter's page, so neither is a leak, but indexing them would append state words to every
 * document - the one state a user actually searches for is the lifecycle status, projected as its display
 * label.
 *
 * ONE LETTER, SEVERAL INDEX ROWS, ONE CARD
 * ---------------------------------------
 * `Letter.bodyHtml` is bounded by the database at 200 000 characters, and the platform's projection
 * contract bounds ONE row's text field far below that, so a long letter is indexed as PASSAGES:
 * `${letterId}#0`, `${letterId}#1`, and so on. The four metadata fields are carried only by passage 0, so
 * metadata is not repeated into every vector; every passage is authorized by re-reading its PARENT letter
 * under the rule above; and each entry tells the platform which entity it presents, so `GET /search` shows
 * ONE card per letter with the entity's own id and route. What this phase does NOT add is a second source,
 * a second index, or a second authorization rule.
 *
 * PHASE SEARCH-CORRESPONDENCE-3 added a SECOND family of passages to the SAME namespace — one per attachment
 * display name, `${letterId}#a${attachmentId}` — and it collapses by exactly the same mechanism. What is new
 * is that an attachment passage needs a SECOND authorization fact: the parent letter's predicate AND the
 * attachment's own row, re-read and matched against the parent the passage claims. Never one without the
 * other, and never inferred from the other.
 *
 * NO INVENTED VOCABULARY, AND NO INVENTED DIRECTION
 * ------------------------------------------------
 * The Letter model has no incoming/outgoing column and this adapter does not add one: the "incoming" and
 * "outgoing" pages are VIEWS of the same canonical record (the inbox lists letters addressed to me, the
 * sent list lists letters I sent), not attributes of it. Indexing a fabricated direction word would make
 * every letter answerable by a query about a state it does not have. Equally, no generic word (the module's
 * own name, "letter", "correspondence") is appended to every document: the searchable text is the letter's
 * own number, subject, category, status and readable body, which is what lets a query naming a SUBJECT find
 * the letter rather than merely the module.
 */
@Injectable()
export class LetterSearchSourceService implements SearchSourceAdapter {
  private readonly logger = new Logger(LetterSearchSourceService.name);

  /**
   * The writer handle `register` returned, bound to this source's key by the platform: `project` and
   * `remove` physically cannot name another source's namespace.
   */
  private readonly handle: RegisteredSearchSource;

  readonly descriptor: SearchSourceDescriptor = {
    key: CORRESPONDENCE_LETTER_SEARCH_SOURCE_KEY,
    ownerModuleId: CORRESPONDENCE_SEARCH_OWNER_MODULE_ID,
    weightClass: CORRESPONDENCE_LETTER_SEARCH_SOURCE_WEIGHT_CLASS,
    routeTemplate: CORRESPONDENCE_LETTER_SEARCH_SOURCE_ROUTE_TEMPLATE,
    // NO `requiredModuleId` AND NO `requiredFeatureId`, AND THAT IS A FINDING, NOT AN OMISSION.
    //
    // Correspondence is not a separately sellable capability: `correspondence.controller.ts` carries
    // `@UseGuards(JwtAuthGuard)` and NO `@RequiresModule(...)`/`@RequiresFeature(...)` anywhere, and
    // `src/search/intent/intent-catalogue.ts` records the same fact for its own suggestions ("there is
    // no entitlement question to ask"). Declaring a requirement here would either invent an entitlement
    // no tenancy can hold — making the source PERMANENTLY invisible, which is the failure the
    // platform's `SOURCE_REQUIREMENT_INVALID` refusal exists to prevent — or borrow another module's
    // key and gate letters on a subscription letters do not have.
    //
    // What IS enforced is what the module really has: the platform's source-availability gate runs
    // before authorization, and this source declares nothing for it to fail on, exactly as the
    // letters' own routes do.
    //
    // WHICH IDENTIFIER THIS SOURCE'S ROWS CARRY.
    //
    // `letterSearchProjection` indexes `letterNumber`, minted by this module's own
    // `LetterNumberService` in one exact shape, so the source may claim it: when a query names a letter
    // number that exists nowhere, the identifier arm is the only way this namespace may be retrieved,
    // so a valid-looking number cannot be answered with a semantically similar letter about something
    // else. `correspondence-letter-number` is a member of the platform's closed format set
    // (`QUERY_IDENTIFIER_FORMATS`) extracted by the platform's ONE extractor — this module adds no
    // parser and no regular expression of its own.
    identifierFormats: ['correspondence-letter-number'],
    // NO `identityRepresentation`. That declaration decides which of two cards survives when the SAME
    // SUBJECT is represented by two sources (HR-SEARCH-5 deduplication). A letter is not a
    // representation of a person's account or personnel file — it holds no person-identity link this
    // module may disclose — so it claims no role and can never win such a tie.
  };

  constructor(
    // The platform port. A required dependency on purpose: a missing binding must fail at boot rather
    // than start with a silent half-source.
    @Inject(SEARCH_SOURCE_PORT) port: SearchSourcePort,
    private readonly prisma: CorrespondencePrismaService,
    // The module's own permission resolution — the SAME service `CorrespondenceService.scope` asks, so
    // the search adapter and the HTTP path evaluate one authority set and cannot drift.
    private readonly permissions: PermissionService,
    /**
     * PHASE SEARCH-CORRESPONDENCE-4: the approved storage abstraction, injected OPTIONALLY.
     *
     * OPTIONAL, NOT REQUIRED, AND THAT IS THE FAIL-CLOSED CHOICE RATHER THAN A CONVENIENCE. This adapter is
     * composed by three different graphs — the module, the operator's backfill CLI and the E2E harness — and a
     * process that has no storage bound must still BOOT, still register this source, still project metadata,
     * body and file names, and simply contribute no content passages. Making the dependency required would
     * turn "no object store in this process" into a boot failure of the entire correspondence module, which
     * would be a far larger outage than the feature it protects.
     *
     * IT IS NEVER TOUCHED DURING A SEARCH. `authorize` reads rows and nothing else; bytes are read only by the
     * projection, the backfill and the reconciliation paths, all of which are off the request path.
     */
    @Optional()
    @Inject('IStorageProvider')
    private readonly storage?: IStorageProvider
  ) {
    this.handle = port.register(this);
  }

  /**
   * The security boundary: which of these passages may this actor read, RIGHT NOW.
   *
   * BATCHED BY CONSTRUCTION — the platform groups candidates by source and issues ONE call, so this costs
   * one statement (plus three cached permission reads) per search, however many passages matched. Each
   * answer is keyed by the passage id the platform asked about, so a passage of one letter can never be
   * answered with another letter's entry.
   *
   * THE PREDICATE IS THIS MODULE'S, NOT SEARCH'S. `activeVisibleLetterWhere(scope)` is the shared access
   * rule plus the "not in the trash" restriction the normal lists also apply, so a letter whose own detail
   * page would refuse the caller cannot appear here, and a trashed draft cannot appear at all — and it is
   * the SAME rule `GET /correspondence/:id/content` applies before it returns `bodyHtml`, which is why
   * indexing body text through this source discloses nothing to a caller who could not already read it.
   *
   * FAIL-CLOSED, IN ORDER:
   *   * an empty id list asks nothing;
   *   * an id this adapter did not mint is dropped (never guessed at, never truncated to a parent);
   *   * a request whose subject is not the current request context's actor is refused (identity never
   *     comes from an argument);
   *   * an actor without a tenant has no correspondence scope at all;
   *   * a context tenant that DISAGREES with the tenant the platform resolved refuses the whole batch
   *     rather than authorizing against the wrong one.
   *
   * A genuine database failure is NOT caught here: the platform classifies a throw from a source as
   * "this source contributed nothing to this search" and logs it as the error it is, which is the correct
   * outcome for a read that could not be performed. Omitting a row is the shape of "unauthorized", and this
   * adapter only omits rows it has just been unable to verify.
   */
  async authorize(
    request: SearchSourceAuthorizationRequest
  ): Promise<SearchSourceAuthorizationResult> {
    const { actor, entityIds } = request;

    if (entityIds.length === 0) return { entries: [] };

    const scope = await this.scopeFor(actor);
    if (!scope) return { entries: [] };

    // PARSE FIRST, AND FAIL CLOSED ON ANYTHING UNPARSEABLE. The platform asks about ids it read from the
    // index; an id this adapter did not mint is not evidence of anything, and answering it would be
    // inventing an authorization. A passage id resolves to the LETTER it is a fragment of, which is the
    // only entity whose permissions exist.
    const asked = entityIds.map((entityId) => ({
      entityId,
      passage: parseLetterPassageId(entityId),
    }));

    const letterIds = [
      ...new Set(
        asked
          .map((entry) => entry.passage?.letterId)
          .filter((id): id is string => typeof id === 'string' && id.length > 0)
      ),
    ];

    if (letterIds.length === 0) return { entries: [] };

    // ONE STATEMENT for the whole batch, on the PARENT ids: no N+1, and no authorization decision derived
    // from the index, from an old projection or from a name inside the text.
    const rows = await this.prisma.letter.findMany({
      where: { AND: [activeVisibleLetterWhere(scope), { id: { in: letterIds } }] },
      select: LETTER_SEARCH_SELECT,
    });

    // ...AND ONE MORE STATEMENT FOR THE ATTACHMENT SIDE, ALSO FOR THE WHOLE BATCH.
    //
    // PHASE SEARCH-CORRESPONDENCE-3: an attachment passage is NOT authorized by its parent letter alone. The
    // parent proves the caller may read the letter; the ATTACHMENT must still exist and must still be attached
    // to the very letter the passage names — and the two facts are decided by two reads, in one round trip
    // each, so the second answer can never be inferred from the first. Deduplicated by attachment id, so ten
    // passages naming one file cost one row.
    // PHASE SEARCH-CORRESPONDENCE-4: BOTH attachment families are fetched by the same statement — the file-name
    // passage and the CONTENT window both need the authoritative row, for the same reason (the relation must
    // still hold) and for one more (a content passage must still be eligible). A BODY passage needs neither.
    const attachments = await this.attachmentsByIds(
      asked.flatMap((entry) =>
        entry.passage && entry.passage.kind !== 'BODY' ? [entry.passage.attachmentId] : []
      )
    );

    const byId = new Map(rows.map((row) => [row.id, row]));
    const entries: SearchSourceAuthorizedEntry[] = [];

    for (const { entityId, passage } of asked) {
      if (!passage) continue;

      const row = byId.get(passage.letterId);
      if (!row) continue; // Gone, trashed, another tenant, or not visible to this actor any more.

      // PHASE SEARCH-CORRESPONDENCE-4: a CONTENT passage is authorized by the SAME two facts as a file name —
      // the parent letter above, and the relation still holding — plus the one fact that makes it a CONTENT
      // passage at all: the attachment's content must still be ELIGIBLE, re-derived here from the row's own
      // declared type and byte count, with no file read and no index consulted.
      //
      // WHY THAT THIRD CHECK IS NOT REDUNDANT. A content passage can outlive its own eligibility in exactly one
      // way: somebody edits the row. No route in this module updates a `LetterAttachment`, which is why the
      // re-derivation is cheap and decisive rather than a second guess — and why a row that HAS been changed
      // behind the module's back cannot keep serving content the current contract no longer covers. The
      // direction is fail-closed: ineligible means no entry, so the passage resolves to nothing.
      if (passage.kind === 'CONTENT') {
        const attachment = attachments.get(passage.attachmentId);
        if (!attachment || attachment.letterId !== passage.letterId) continue;

        const eligibility = attachmentContentEligibility({
          mimeType: attachment.mimeType,
          size: attachment.size,
        });
        if (!eligibility.eligible) continue;

        // NO CONTENT-DERIVED SNIPPET, DELIBERATELY. The phrase that matched lives in `SearchDocument.searchText`,
        // and this adapter must not treat the index as a source of truth: it holds no Core handle by design, and
        // re-reading the bytes to reproduce the window would put an extraction on the query path. So the card
        // carries the letter's OWN metadata — exactly what a metadata-only match carries — and never a fragment
        // of the document, which is also what keeps raw extracted text out of every response.
        entries.push({
          entityId,
          aggregateEntityId: row.id,
          title: letterSearchTitle(row),
          snippetFields: letterSearchMetadataSnippetFields(row),
          timestamp: letterSearchTimestamp(row),
        });
        continue;
      }

      if (passage.kind === 'ATTACHMENT') {
        const attachment = attachments.get(passage.attachmentId);

        // FAIL CLOSED, THREE WAYS, AND EACH ONE IS A REAL STATE THIS DOMAIN REACHES:
        //
        //   * the row is absent          — the attachment was detached (`DELETE /correspondence/attachments/:id`
        //                                  hard-deletes it), so a passage left in the index is stale;
        //   * it belongs to another letter — a forged or corrupted passage id, which must not be repaired by
        //                                  "trusting the parent": the parent is what the ATTACKER chose;
        //   * its name no longer yields searchable text — the projection could not have produced this passage.
        //
        // Note what is NOT a condition here: the uploader's identity, and the file's own metadata. Attachment
        // authorization in this module is the letter's own predicate plus the RELATION still holding, and
        // nothing else — inventing a stricter rule here would hide letters from people the module's own
        // attachment endpoints show them to.
        if (!attachment || attachment.letterId !== passage.letterId) continue;

        const name = letterAttachmentSearchText(attachment.fileName);
        if (name === null) continue;

        entries.push({
          entityId,
          // THE PARENT LETTER IS WHAT THE CARD PRESENTS. The attachment id and the passage id never leave the
          // server: `sourceId` and the href are composed from this aggregate id by the platform.
          aggregateEntityId: row.id,
          title: letterSearchTitle(row),
          // THE NAME THE CALLER MATCHED, and only that: it is the same string the module's own attachment list
          // returns to the same audience, it is plain text, and it carries no storage fact.
          snippetFields: [name],
          timestamp: letterSearchTimestamp(row),
        });
        continue;
      }

      entries.push({
        // THE ID THE PLATFORM ASKED ABOUT, echoed exactly: the platform matches answers to candidates by
        // this id, and an answer under a different id would be silently dropped.
        entityId,
        // ...AND THE ENTITY IT PRESENTS. This is what keeps a five-passage letter a single card, and what
        // makes the card open the letter rather than a fragment of it.
        aggregateEntityId: row.id,
        title: letterSearchTitle(row),
        // The passage the caller matched, so the highlighted phrase is in the snippet.
        snippetFields: letterSearchSnippetFields(row, passage.chunkIndex),
        timestamp: letterSearchTimestamp(row),
      });
    }

    return { entries };
  }

  /**
   * The acting scope for a search, or `null` when this request has none.
   *
   * The tenant comes from `RequestContextService` — the interceptor's server-derived snapshot, the
   * same source the HTTP path uses — and never from the contract's own field, which is only
   * CROSS-CHECKED against it. The three permission questions are the three `CorrespondenceService.scope`
   * asks, through the same service, so the manager and confidential entitlements that decide
   * visibility are resolved identically on both paths.
   */
  private async scopeFor(actor: SearchSourceActorContext): Promise<CorrScope | null> {
    const context = RequestContextService.get();

    if (!context?.userId || context.userId !== actor.userId) return null;

    const tenantId = context.tenantId ?? null;
    if (!tenantId) return null;
    // EXACT AGREEMENT, NOT "NO OPINION". The platform derives `actor.tenantId` from this same context,
    // so the two can differ only if one of them was built wrong — a tenant-less actor claim against a
    // tenanted context included. Both are refused: authorizing against a tenant the platform did not
    // state is exactly the ambiguity the fail-closed direction exists for.
    if (actor.tenantId !== tenantId) return null;

    const [canManage, canReadConfidential, canWriteConfidential] = await Promise.all([
      this.permissions.userHasPermission(actor.userId, Permissions.CORRESPONDENCE_MANAGE),
      this.permissions.userHasPermission(
        actor.userId,
        Permissions.CORRESPONDENCE_CONFIDENTIAL_READ
      ),
      this.permissions.userHasPermission(
        actor.userId,
        Permissions.CORRESPONDENCE_CONFIDENTIAL_MANAGE
      ),
    ]);

    return { userId: actor.userId, tenantId, canManage, canReadConfidential, canWriteConfidential };
  }

  /**
   * Pushes (or refreshes) one letter's projection through the registered handle.
   *
   * NEVER THROWS, and never reports success it did not have: a refusal, a skip and a storage failure
   * are each logged, and the business write that already committed stands. The projection is a derived
   * cache whose authority is the row, which is re-read on every search.
   */
  async project(row: LetterSearchRow): Promise<void> {
    await this.projectRows([row]);
  }

  /**
   * Re-reads ONE letter and projects it — the single call-site contract for the lifecycle hooks, so a
   * caller never has to know which fields the projection carries.
   *
   * IT RE-READS ON PURPOSE. The number is minted at send, the subject and category are edited in the
   * composer, the status moves through the canonical transitions, and the display date can be set from
   * the letter's own date — all of them are projected, so a projection built from the CALLER's copy of
   * the row would be stale in exactly those cases and `sourceUpdatedAt` would describe a version that
   * never existed.
   *
   * A ROW THAT IS NOT THERE (another tenant's id, or one already in the trash) is logged and skipped:
   * there is nothing to project, and inventing a removal here would be a deletion path this adapter
   * does not own.
   */
  async refresh(tenantId: string, letterId: string): Promise<void> {
    await this.refreshMany(tenantId, [letterId], { reportMissing: true });
  }

  /**
   * Re-reads and projects a BATCH of letters in chunks the platform's projection bound accepts.
   *
   * CHUNKED, NOT UNBOUNDED: `handle.project` refuses a batch larger than `MAX_SEARCH_PROJECTION_BATCH`
   * and the refusal is whole-batch, so a bulk operation would otherwise project NOTHING while reporting
   * one error.
   *
   * NEVER THROWS: a read failure and a projection failure are both logged; the committed correspondence
   * write stands either way.
   */
  async refreshMany(
    tenantId: string,
    letterIds: readonly string[],
    options: { reportMissing?: boolean } = {}
  ): Promise<void> {
    const unique = [...new Set(letterIds.filter((id) => typeof id === 'string' && id.length > 0))];
    if (unique.length === 0) return;

    try {
      for (let at = 0; at < unique.length; at += MAX_SEARCH_PROJECTION_BATCH) {
        const slice = unique.slice(at, at + MAX_SEARCH_PROJECTION_BATCH);

        const rows = await this.prisma.letter.findMany({
          where: { id: { in: slice }, tenantId, deletedAt: null },
          select: LETTER_SEARCH_SELECT,
        });

        if (options.reportMissing && rows.length === 0) {
          this.logger.warn(
            `Search projection skipped letter ${slice.join(', ')}: no active row in tenant ${tenantId}`
          );
          continue;
        }

        await this.projectRows(rows);
      }
    } catch (error) {
      this.logger.error(
        `Search projection refresh failed for letter(s) ${unique.join(', ')}: ${
          error instanceof Error ? error.message : 'unknown error'
        }`
      );
    }
  }

  /**
   * Withdraws a letter's projection - the soft-delete side of the lifecycle.
   *
   * EVERY PASSAGE IS WITHDRAWN, NOT JUST THE FIRST: a letter that needed five passages must leave nothing
   * behind, and the projection cannot read the index back (no Core handle, by design), so it names the whole
   * possible range and lets the platform's idempotent delete do the pruning. `#0` is included, so a letter
   * with no readable body is withdrawn exactly like any other.
   *
   * CALLED ONLY AFTER THE AUTHORITATIVE STATE HAS MOVED (the letter is committed as trashed and its
   * TrashItem exists). Removal is idempotent, so a repeated call is a no-op, and a FAILED removal is logged
   * rather than thrown: a trashed letter is already invisible to Search because `authorize` re-reads
   * `deletedAt`, so a stale projection is a stale CACHE and never a disclosure. That ordering is what makes
   * the cross-database window harmless in the safe direction.
   */
  async discard(letterIds: readonly string[]): Promise<void> {
    const unique = [...new Set(letterIds.filter((id) => typeof id === 'string' && id.length > 0))];
    if (unique.length === 0) return;

    // THE ATTACHMENT IDS ARE READ FROM THIS MODULE'S OWN DATABASE, and a failure to read them must NOT fail a
    // committed soft delete: the letter is already invisible to Search (authorize re-reads `deletedAt`), so the
    // worst case is a stale cache entry that resolves to nothing and is REPORTED by the reconciliation script.
    let attachments = new Map<string, LetterAttachmentSearchRow[]>();
    try {
      attachments = await this.attachmentsForLetters(unique);
    } catch (error) {
      this.logger.error(
        `Attachment passages not withdrawn for ${unique.length} letter(s): ${
          error instanceof Error ? error.message : 'unknown error'
        }`
      );
    }

    const ids = unique.flatMap((letterId) => [
      ...letterChunkRemovalIds(letterId),
      ...letterAttachmentPassageIds(
        letterId,
        (attachments.get(letterId) ?? []).map((attachment) => attachment.id)
      ),
      // PHASE SEARCH-CORRESPONDENCE-4: the content family of EVERY attachment of the letter, by the same
      // "name the whole possible range" rule the body family uses. A trashed letter must leave nothing behind
      // in ANY of its three families, not merely the two that existed when this method was written.
      ...letterContentRemovalIdsFor(
        letterId,
        (attachments.get(letterId) ?? []).map((attachment) => attachment.id)
      ),
    ]);

    const letters = await this.removeInBatches(ids);
    if (letters > 0) {
      this.logger.log(`Search projection withdrawn for ${unique.length} letter(s)`);
    }
  }

  /**
   * Withdraws ONE OR MORE attachment passages of one letter — the detach side of the lifecycle.
   *
   * WHY THIS EXISTS SEPARATELY FROM `discard`. `discard` names every passage a letter COULD have, and for body
   * passages that is possible because their ids are positional (`#0`..`#119`). An attachment passage id
   * contains the ATTACHMENT's id, so it is nameable only while the row that carries that id still exists — and
   * `CorrespondenceAttachmentService.remove` deletes the row before this is called. So the caller, which held
   * the id a moment earlier, passes it in. That is not a workaround: it is the only ordering in which the exact
   * passage can be named without reading the index, which this adapter deliberately cannot do.
   *
   * NEVER THROWS. Like every other lifecycle withdrawal here, a failure leaves a STALE CACHE ENTRY and not a
   * disclosure: `authorize` re-reads the attachment and finds none, so the passage resolves to nothing. A
   * detachment must not fail because an index write did.
   */
  async withdrawAttachmentPassages(
    letterId: string,
    attachmentIds: readonly string[]
  ): Promise<void> {
    if (typeof letterId !== 'string' || letterId.length === 0) return;

    const ids = [
      ...letterAttachmentPassageIds(letterId, attachmentIds),
      // PHASE SEARCH-CORRESPONDENCE-4: the CONTENT family of the SAME attachment goes with the name. A
      // detachment is the one event where both families lose their authority at once — the row is gone, so the
      // name is no longer readable and the text no longer has an owner — and withdrawing only the name would
      // leave the extracted text of a file the caller just deleted sitting in the shared index.
      ...letterContentRemovalIdsFor(letterId, attachmentIds),
    ];

    if (ids.length === 0) return;

    const submitted = await this.removeInBatches(ids);

    if (submitted > 0) {
      this.logger.log(
        `Search projection withdrawn for ${ids.length} attachment passage(s) of one letter`
      );
    }
  }

  /**
   * REBUILDS THE PROJECTION OF EVERY ELIGIBLE ACTIVE LETTER, IN BOUNDED CURSOR PAGES.
   *
   * WHY THIS EXISTS AT ALL. Lifecycle hooks only cover letters written AFTER this phase shipped. The letters
   * already in `correspondence_db` carry a projection built before body text was indexed, so without a
   * backfill the feature would work only for new mail - the single most misleading kind of "done".
   *
   * WHAT IT IS: the incremental path, applied in bulk. Same extractor, same mapper, same platform writer,
   * same idempotent upsert per passage, so an operator can run it twice and get the same index. It reads the
   * AUTHORITATIVE rows from this module's own database and never joins across databases.
   *
   * WHAT IT IS NOT: a second indexer. There is no new queue, no outbox and no distributed transaction - a
   * letter lost to a crash mid-backfill is simply picked up by the next run, because the projection is
   * derived from the row rather than from an event.
   *
   * BOUNDED BY CONSTRUCTION: keyset pagination on `id` (never OFFSET, which re-reads and grows quadratically),
   * `batchSize` capped at the platform's projection bound, and an optional `maxLetters` so an operator can do a
   * short, observable run first. Eligibility is the module's own: not in the trash, and a real tenant - a
   * tenant-less letter has no correspondence scope at all (`scopeFor` refuses it), so projecting it would only
   * mint a row no caller could ever reach.
   */
  async backfill(
    options: {
      tenantId?: string;
      batchSize?: number;
      maxLetters?: number;
      dryRun?: boolean;
      /**
       * PHASE SEARCH-CORRESPONDENCE-4: whether the CONTENT family is included in this run. Default `true`.
       *
       * `false` restores exactly the behaviour this command had before the content family existed — metadata,
       * body and file names only, no file read at all. It exists for the one operational case that has no
       * substitute: an operator repairing a body/filename divergence on a cluster whose object store is not
       * reachable from where the command runs, who must still be able to rebuild the other two families.
       */
      extractContent?: boolean;
    } = {}
  ): Promise<{
    letters: number;
    passages: number;
    /** Attachments whose text became searchable in this run. */
    contentIndexed: number;
    /** Attachments that contributed no text, for a sanitized reason. */
    contentSkipped: number;
    /**
     * DRY RUN ONLY: eligible attachments counted from their own metadata, with NO file read.
     *
     * Reported separately from `contentIndexed` because it answers a different question — "how many files
     * WOULD be read" rather than "how many passages were written" — and because conflating them would make a
     * dry run look like it had measured something it deliberately did not touch.
     */
    contentEligible: number;
    completed: boolean;
  }> {
    const batchSize = Math.min(
      Math.max(Math.trunc(options.batchSize ?? 50), 1),
      MAX_SEARCH_PROJECTION_BATCH
    );

    let letters = 0;
    let passages = 0;
    let contentIndexed = 0;
    let contentSkipped = 0;
    let contentEligible = 0;
    let cursor: string | undefined;
    let completed = false;

    for (;;) {
      if (options.maxLetters !== undefined && letters >= options.maxLetters) break;

      const remaining =
        options.maxLetters === undefined
          ? batchSize
          : Math.min(batchSize, options.maxLetters - letters);
      const take = Math.max(remaining, 1);

      const rows = await this.prisma.letter.findMany({
        where: {
          deletedAt: null,
          tenantId: options.tenantId ?? undefined,
          ...(cursor ? { id: { gt: cursor } } : {}),
        },
        select: LETTER_SEARCH_SELECT,
        orderBy: { id: 'asc' },
        take,
      });

      if (rows.length === 0) {
        completed = true;
        break;
      }

      // A DRY RUN COUNTS WHAT WOULD BE WRITTEN AND WRITES NOTHING, AND READS NO FILE: the first question an
      // operator asks is "how much work is this", and answering it must not cost a provider call OR a storage
      // round trip per attachment. What it CAN say from metadata alone is how many attachments are eligible to
      // be read (`contentEligible`), which is the number that predicts the run's cost; the passage count for
      // the content family is genuinely unknown until the files are read, and the report says so rather than
      // inventing an estimate and calling it a measurement.
      if (options.dryRun) {
        let attachments = new Map<string, LetterAttachmentSearchRow[]>();
        try {
          attachments = await this.attachmentsForLetters(rows.map((row) => row.id));
        } catch (error) {
          this.logger.error(
            `Attachment passages not counted for ${rows.length} letter(s): ${
              error instanceof Error ? error.message : 'unknown error'
            }`
          );
        }

        for (const row of rows) {
          const own = attachments.get(row.id) ?? [];

          passages += letterSearchProjections(row, own).length;

          if (options.extractContent === false) continue;

          // ONE PROVISIONAL PASSAGE PER ELIGIBLE ATTACHMENT, so the total is a LOWER BOUND an operator can
          // plan with — a file with text contributes at least one passage, and a file without contributes none.
          contentEligible += own.filter(
            (attachment) =>
              attachmentContentEligibility({
                mimeType: attachment.mimeType,
                size: attachment.size,
              }).eligible
          ).length;
        }
      } else {
        const outcome = await this.projectRows(rows, { extractContent: options.extractContent });

        passages += outcome.passages;
        contentIndexed += outcome.contentIndexed;
        contentSkipped += outcome.contentSkipped;
      }

      letters += rows.length;
      cursor = rows[rows.length - 1].id;

      if (rows.length < take) {
        completed = true;
        break;
      }
    }

    this.logger.log(
      `Letter search backfill ${options.dryRun ? 'would project' : 'projected'} ` +
        `${passages} passage(s) for ${letters} letter(s)` +
        `${options.dryRun ? `; ${contentEligible} attachment(s) eligible for content extraction` : ''}` +
        `${options.dryRun ? '' : `; ${contentIndexed} file(s) content-indexed, ${contentSkipped} not`}` +
        `${completed ? '' : ' (bounded run, more letters remain)'}`
    );

    return {
      letters,
      passages,
      contentIndexed,
      contentSkipped,
      contentEligible,
      completed,
    };
  }

  /**
   * THE ONE READ OF THE ATTACHMENT SIDE, FOR A WHOLE BATCH OF LETTERS.
   *
   * WHY IT IS A METHOD RATHER THAN A QUERY AT EACH CALL SITE. Projection, backfill and soft-delete
   * withdrawal all need "the searchable attachments of these letters", and a per-call-site `findMany` is how
   * an N+1 appears: the projection path has a letter batch of up to `MAX_SEARCH_PROJECTION_BATCH`, so a
   * relation load per row would be 50 round trips per batch and thousands on a backfill. One statement,
   * chunked only to the platform's own batch bound, and grouped in this process.
   *
   * ORDERED BY `id`, NOT `createdAt`: the order is the order rows are projected in, and a tie in `createdAt`
   * (two uploads inside one millisecond) would otherwise make that order non-deterministic. The passages have
   * stable identities either way — the order is only about a log line and a test reading the same way twice.
   *
   * A READ FAILURE PROPAGATES. Callers that must not fail a business write catch it themselves; the
   * authorization path must never swallow it, because a swallowed failure there would look like "no such
   * attachment" and silently deny. Those are different answers and they stay different.
   */
  private async attachmentsForLetters(
    letterIds: readonly string[]
  ): Promise<Map<string, LetterAttachmentSearchRow[]>> {
    const unique = [
      ...new Set(letterIds.filter((id): id is string => typeof id === 'string' && id.length > 0)),
    ];
    const byLetter = new Map<string, LetterAttachmentSearchRow[]>();
    if (unique.length === 0) return byLetter;

    for (let at = 0; at < unique.length; at += MAX_SEARCH_PROJECTION_BATCH) {
      const slice = unique.slice(at, at + MAX_SEARCH_PROJECTION_BATCH);

      const rows = await this.prisma.letterAttachment.findMany({
        where: { letterId: { in: slice } },
        select: LETTER_ATTACHMENT_SEARCH_SELECT,
        orderBy: { id: 'asc' },
      });

      for (const row of rows) {
        const bucket = byLetter.get(row.letterId);
        if (bucket) bucket.push(row);
        else byLetter.set(row.letterId, [row]);
      }
    }

    return byLetter;
  }

  /**
   * The authoritative attachment rows named by a list of attachment ids — the AUTHORIZATION read.
   *
   * Deduplicated, chunked to the platform's batch bound, and keyed by the ATTACHMENT id. The parent is
   * deliberately NOT part of the lookup: the passage id states which letter it belongs to, and
   * comparing that claim with the row's own `letterId` is what refuses a forged passage. A query that joined
   * the two would answer the attacker's question instead of checking it.
   */
  private async attachmentsByIds(
    ids: readonly string[]
  ): Promise<Map<string, LetterAttachmentSearchRow>> {
    const unique = [
      ...new Set(ids.filter((id): id is string => typeof id === 'string' && id.length > 0)),
    ];
    const byId = new Map<string, LetterAttachmentSearchRow>();
    if (unique.length === 0) return byId;

    for (let at = 0; at < unique.length; at += MAX_SEARCH_PROJECTION_BATCH) {
      const slice = unique.slice(at, at + MAX_SEARCH_PROJECTION_BATCH);

      const rows = await this.prisma.letterAttachment.findMany({
        where: { id: { in: slice } },
        select: LETTER_ATTACHMENT_SEARCH_SELECT,
      });

      for (const row of rows) byId.set(row.id, row);
    }

    return byId;
  }

  /* =======================================================================================================
   * PHASE SEARCH-CORRESPONDENCE-4: THE ONLY PLACE THIS ADAPTER READS BYTES
   *
   * EVERYTHING BELOW IS OFF THE REQUEST PATH. `authorize` never calls it — a search must never become an
   * extraction — and the only callers are the lifecycle projection, the operator's backfill and the read-only
   * reconciliation script. That is the whole reason this feature could be added to an adapter whose job is to
   * answer a permission question in one statement.
   * ===================================================================================================== */

  /**
   * The EXTRACTION read of the attachment side: one statement per batch, `storageKey` included.
   *
   * SEPARATE FROM `attachmentsForLetters` ON PURPOSE. That method feeds the projection and the authorization
   * answer, and this phase's own rule is that the object path must not travel on a row those paths can see. Two
   * reads, two allowlists, and the expensive one is only reached by code that is about to read a file.
   */
  private async attachmentContentRowsFor(
    letterIds: readonly string[]
  ): Promise<LetterAttachmentContentRow[]> {
    const unique = [
      ...new Set(letterIds.filter((id): id is string => typeof id === 'string' && id.length > 0)),
    ];
    const rows: LetterAttachmentContentRow[] = [];
    if (unique.length === 0) return rows;

    for (let at = 0; at < unique.length; at += MAX_SEARCH_PROJECTION_BATCH) {
      const slice = unique.slice(at, at + MAX_SEARCH_PROJECTION_BATCH);

      rows.push(
        ...(await this.prisma.letterAttachment.findMany({
          where: { letterId: { in: slice } },
          select: LETTER_ATTACHMENT_CONTENT_SELECT,
          // Ordered by id, for the same reason the name family is: a tie in `createdAt` would otherwise make
          // the order (and therefore the log lines) non-deterministic. Identity never depends on the order.
          orderBy: { id: 'asc' },
        }))
      );
    }

    return rows;
  }

  /**
   * Reads and extracts the content of every eligible attachment of these letters, SEQUENTIALLY AND BOUNDED.
   *
   * WHY SEQUENTIAL. Every read is a network round trip to the object store and every extraction is a
   * synchronous decode of up to `MAX_ATTACHMENT_CONTENT_BYTES`; running them in parallel would multiply the
   * memory one letter can make this process hold by its number of attachments. One at a time caps that at one
   * buffer, which is the bound the phase's resource section asks for.
   *
   * WHY A FAILURE NEVER THROWS. The caller is either a committed business write (an upload, a send, a restore)
   * or a bulk operator run. In both cases a storage outage must not fail the write — and must not silently
   * DELETE a projection that is still valid either, which is why a transient failure returns `prune: false`.
   * The divergence that leaves behind is exactly what `search:reconcile:correspondence` reports.
   *
   * WHY THE ELIGIBILITY CHECK COMES FIRST. It costs one comparison and saves a storage round trip for every
   * PDF, image or archive a letter carries, and those are the majority of real attachments.
   */
  private async extractContents(
    rows: readonly LetterSearchRow[]
  ): Promise<Map<string, LetterAttachmentContentState>> {
    const states = new Map<string, LetterAttachmentContentState>();

    // NO STORAGE BOUND IN THIS PROCESS: nothing is extracted and nothing is pruned — the same fail-closed
    // shape as a transient failure, because this adapter cannot tell whether a projection it cannot refresh
    // is still correct.
    if (!this.storage || rows.length === 0) return states;

    let attachments: LetterAttachmentContentRow[] = [];
    try {
      attachments = await this.attachmentContentRowsFor(rows.map((row) => row.id));
    } catch (error) {
      this.logger.error(
        `Attachment content not extracted for ${rows.length} letter(s): ${
          error instanceof Error ? error.message : 'unknown error'
        }`
      );
      return states;
    }

    for (const attachment of attachments) {
      const eligibility = attachmentContentEligibility({
        mimeType: attachment.mimeType,
        size: attachment.size,
      });

      states.set(
        attachment.id,
        eligibility.eligible
          ? await this.extractOne(attachment)
          : { passages: [], prune: true, reason: eligibility.reason }
      );
    }

    const states_ = [...states.values()];
    const indexed = states_.filter((state) => state.passages.length > 0).length;
    const skipped = states_.length - indexed;

    if (skipped > 0) {
      // SANITIZED COUNTS ONLY. No filename, no attachment id, no storage key and — above all — no extracted
      // text: an operator learns how much of the corpus is content-searchable, and nothing about what is in it.
      const reasons = [...new Set(states_.map((state) => state.reason).filter(Boolean))].join(', ');
      this.logger.log(
        `Attachment content: ${indexed} file(s) indexed, ${skipped} not extracted (${reasons})`
      );
    }

    return states;
  }

  /**
   * One attachment: read, extract, window, classify. NEVER THROWS — every failure becomes a state.
   *
   * THE FOUR OUTCOMES IT CAN PRODUCE, and what each authorizes the projection to do:
   *
   *   windows            — project them, then prune the range from `windows.length` on;
   *   a DEFINITIVE miss  — withdraw the whole range (nothing valid can be there);
   *   a TRANSIENT miss   — leave the existing projection untouched (never destroy a valid one on a hiccup);
   *   a MISSING object   — withdraw the whole range, because the file the passages describe is no longer
   *                        accessible and §9.4 is explicit that stale content must then go immediately.
   */
  private async extractOne(
    attachment: LetterAttachmentContentRow
  ): Promise<LetterAttachmentContentState> {
    try {
      const bytes = await this.storage!.readObject(attachment.storageKey, {
        // THE CEILING FOLLOWS THE DECLARED TYPE, from the same function the eligibility rule uses, so a PDF is
        // allowed the byte budget its structure needs and a text file keeps the one measured for text. An object
        // above its ceiling is refused by the STORE, while it is still a stream, and never becomes a buffer here.
        maxBytes: attachmentContentByteCeiling(attachment.mimeType),
        timeoutMs: ATTACHMENT_CONTENT_READ_TIMEOUT_MS,
      });

      // AWAITED, because a PDF's parser runs in its own thread; a text file still decodes synchronously inside. The
      // stored display name travels with the request for exactly one comparison — the PDF extension-consistency rule.
      const extraction = await extractAttachmentContent({
        mimeType: attachment.mimeType,
        bytes,
        fileName: attachment.fileName,
      });

      if (!extraction.extracted) {
        return {
          passages: [],
          prune: isDefinitiveExtractionFailure(extraction.reason),
          reason: extraction.reason,
        };
      }

      const windows = planLetterSearchChunks(extraction.text);

      // THE PASSAGE CEILING, ENFORCED ON THE REAL WINDOW COUNT and not on the character count alone: the
      // planner fills each window towards the field bound but can produce more windows than `chars / bound`
      // when a document is a run of near-bound lines. Exceeding it is a REFUSAL, never a truncation.
      if (windows.length > MAX_ATTACHMENT_CONTENT_CHUNKS) {
        return {
          passages: [],
          prune: true,
          reason: ATTACHMENT_CONTENT_SKIP_REASONS.passage_limit_exceeded,
        };
      }

      return { passages: windows, prune: true };
    } catch (error) {
      const failure = classifyStorageFailure(error);

      return { passages: [], prune: failure.definitive, reason: failure.reason };
    }
  }

  /**
   * Removes a list of passage ids in platform-sized batches. Returns how many ids were submitted.
   *
   * ONE PLACE, because removal happens on two paths (soft delete, and the prune after a shrinking body) and
   * two copies of the batching rule would be two chances to exceed the platform's per-call bound - which is a
   * REFUSAL of the whole call, i.e. nothing removed and one error line.
   */
  private async removeInBatches(ids: readonly string[]): Promise<number> {
    let submitted = 0;

    for (let at = 0; at < ids.length; at += MAX_SEARCH_PROJECTION_BATCH) {
      const slice = ids.slice(at, at + MAX_SEARCH_PROJECTION_BATCH);
      submitted += slice.length;

      try {
        const result = await this.handle.remove(slice);

        if (result.status === 'rejected') {
          this.logger.error(
            `Search projection removal refused for ${slice.length} passage(s): ${result.code}`
          );
        }
      } catch (error) {
        this.logger.error(
          `Search projection removal failed for ${slice.length} passage(s): ${
            error instanceof Error ? error.message : 'unknown error'
          }`
        );
      }
    }

    return submitted;
  }

  /**
   * THE ONE PLACE A LETTER'S PASSAGES ARE SUBMITTED, so batching, logging and pruning cannot diverge.
   *
   * ROWS, NOT LETTERS, ARE WHAT THE PLATFORM BOUNDS COUNTS: `handle.project` refuses a batch larger than
   * `MAX_SEARCH_PROJECTION_BATCH` and the refusal is whole-batch, so a batch is sliced AFTER the letters have
   * been expanded into passages.
   *
   * PRUNE AFTER PROJECT, AND ONLY WHEN EVERY PROJECTION SUCCEEDED. A body that SHRANK leaves passages the
   * new text no longer covers; they are removed here, by naming the tail of the range the platform's own id
   * space allows. The order matters in both directions: pruning first would open a window in which the
   * letter is unfindable by text it still contains, and pruning after a FAILED projection would delete
   * passages for content that was never re-written - so a failure skips the prune entirely and leaves the
   * previous, complete projection in place.
   *
   * Returns the number of passages submitted, so the backfill can report what it actually did rather than
   * what it hoped to do.
   */
  private async projectRows(
    rows: readonly LetterSearchRow[],
    options: { extractContent?: boolean } = {}
  ): Promise<LetterSearchProjectionOutcome> {
    if (rows.length === 0) return { passages: 0, contentIndexed: 0, contentSkipped: 0 };

    // ONE READ OF THE ATTACHMENT SIDE FOR THE WHOLE LETTER BATCH, and a failure here does NOT lose the body
    // projection: the module's rule is that the index is a derivation of the letter, so if the attachments
    // cannot be read the letter is still projected exactly as it was before this phase existed. What is left
    // behind in that case is at most a stale attachment passage, which `authorize` re-checks against the live
    // row on every search and which the reconciliation script reports.
    let attachments = new Map<string, LetterAttachmentSearchRow[]>();
    try {
      attachments = await this.attachmentsForLetters(rows.map((row) => row.id));
    } catch (error) {
      this.logger.error(
        `Attachment passages not projected for ${rows.length} letter(s): ${
          error instanceof Error ? error.message : 'unknown error'
        }`
      );
    }

    // THE EXTRACTION PASS — the one thing in this method that touches the object store. It runs AFTER the
    // authoritative rows are in memory and BEFORE anything is written, so what it projects is a description of
    // the files as they are now; a file that changes mid-flight is caught by the next refresh, never by a
    // half-applied batch. `extractContents` never throws: a storage outage yields states that prune nothing.
    const contents =
      options.extractContent === false ? NO_CONTENT_STATES : await this.extractContents(rows);

    const records = rows.flatMap((row) =>
      letterSearchProjections(row, attachments.get(row.id) ?? [], contents)
    );
    let failed = false;

    for (let at = 0; at < records.length; at += MAX_SEARCH_PROJECTION_BATCH) {
      const slice = records.slice(at, at + MAX_SEARCH_PROJECTION_BATCH);

      try {
        const result = await this.handle.project(slice);

        if (result.status === 'rejected') {
          this.logger.error(
            `Search projection refused for ${slice.length} passage(s): ${result.code}`
          );
          failed = true;
          continue;
        }

        if (result.skipped.length > 0) {
          this.logger.warn(
            `Search projection skipped ${result.skipped.length} passage(s): nothing indexable`
          );
        }
      } catch (error) {
        this.logger.error(
          `Search projection failed for ${slice.length} passage(s): ${
            error instanceof Error ? error.message : 'unknown error'
          }`
        );
        failed = true;
      }
    }

    if (!failed) {
      // PRUNE AFTER PROJECT, AND ONLY THE TAILS THAT ARE ACTUALLY NAMEABLE.
      //
      // BODY: the range is positional, so the tail past the current body count is nameable from the letter
      // alone.
      //
      // CONTENT (PHASE SEARCH-CORRESPONDENCE-4): the range is positional TOO — `#c<attachment>_<index>` — and
      // the ceiling is a constant, so the tail past the windows just written is nameable as well. Two rules
      // apply, and they are the opposite of each other on purpose: a DEFINITIVE outcome (`prune: true`, no
      // passages — an unsupported type, a binary payload, an object that is gone) withdraws the whole range,
      // while a TRANSIENT one (`prune: false`) withdraws nothing at all, because an object store that blinked
      // is not evidence that a file stopped having text.
      //
      // THE NAME FAMILY IS STILL NOT PRUNED HERE, for the reason it never was: the file name's passage id
      // contains the ATTACHMENT's id, so a stale one cannot be named once its row is gone — the detach hook
      // held the id and withdraws it, and anything the hook missed is DETECTED by
      // `reconcile-correspondence-letter-search.ts` rather than guessed at. Pruning by prefix would be the
      // tempting shortcut and it is the wrong one: it would delete live passages of another family.
      const stale = rows.flatMap((row) => [
        ...letterChunkRemovalIds(row.id).slice(letterBodyProjectionCount(row)),
        ...(attachments.get(row.id) ?? []).flatMap((attachment) => {
          const state = contents.get(attachment.id);
          if (!state || !state.prune) return [];

          return letterContentRemovalIds(row.id, attachment.id).slice(state.passages.length);
        }),
      ]);

      if (stale.length > 0) await this.removeInBatches(stale);
    }

    const projectedContents = [...contents.values()];

    return {
      passages: records.length,
      contentIndexed: projectedContents.filter((state) => state.passages.length > 0).length,
      contentSkipped: projectedContents.filter((state) => state.passages.length === 0).length,
    };
  }
}

/**
 * Extracted passages of one letter, computed ONCE per row object.
 *
 * A `WeakMap` KEYED BY THE ROW, not a TTL cache: the row is read fresh for every search request, so the
 * entry lives exactly as long as the data it describes and can never answer with a body the database no
 * longer holds. Within one request it is what keeps N passages of one letter at ONE extraction instead of
 * N (the authorization answer needs each passage it was asked about).
 */
const passageCache = new WeakMap<LetterSearchRow, string[]>();

/** The readable body of one row, split into the windows the projection uses. */
export function letterBodyPassages(row: LetterSearchRow): string[] {
  const cached = passageCache.get(row);
  if (cached) return cached;

  const passages = planLetterSearchChunks(extractLetterBodyText(row.bodyHtml));
  passageCache.set(row, passages);
  return passages;
}

/**
 * The number of BODY (metadata + body text) passages one row projects — never zero, because passage 0 always
 * exists.
 *
 * A SEPARATE FUNCTION RATHER THAN `letterSearchProjections(row).length`, because that count now includes the
 * attachment family too, and the prune after a shrinking body must name the tail of the BODY range only. Two
 * facts, two functions.
 */
export function letterBodyProjectionCount(row: LetterSearchRow): number {
  return Math.max(letterBodyPassages(row).length, 1);
}

/**
 * ONE letter -> the projection RECORDS its text needs: one per PASSAGE.
 *
 * TWO FAMILIES, IN A FIXED ORDER. The body passages first (passage 0 carrying the four metadata fields), then
 * one passage per searchable attachment file name. The order is what makes the projection COMPARABLE — the
 * same letter and the same attachments always yield the same records in the same order — which is what lets a
 * test assert the shape instead of merely the membership.
 *
 * THE ATTACHMENT PASSAGES COME FROM THE AUTHORITATIVE ROWS THE CALLER HAS JUST READ, and are passed IN rather
 * than re-read here: the mapper stays a pure function of its arguments (so a unit test needs no database), and
 * the batch read that produced them stays in ONE place, where the N+1 cannot appear.
 *
 * THE FIRST PASSAGE CARRIES THE FOUR METADATA FIELDS; THE OTHERS CARRY ONLY BODY TEXT. That asymmetry is
 * deliberate: repeating a subject and a status into every passage of a ten-passage letter would make the
 * letter's metadata dominate its own semantic representation, and would multiply one phrase's weight by
 * the number of passages it happens to span. Passage 0 always exists, so the metadata is always indexed
 * exactly once. An attachment passage likewise carries the NAME ALONE — repeating the subject into it would
 * make the letter answerable through its attachment by a query about its subject, and vice versa.
 *
 * Raw text on purpose: the platform normalizes it through its ONE pipeline (`buildSearchText`), so there
 * is no correspondence-side normalization to drift from the query path's. An absent metadata value
 * contributes nothing (the platform drops blank parts) and travels as `''` so the array's SHAPE is a
 * constant a test can assert. `tenantId` is passed through exactly as the row states it: the column is
 * nullable and this adapter does not invent a tenant a row does not have.
 *
 * COMPLETE LEXICAL COVERAGE, BY CONSTRUCTION. Every character of the extracted body appears in exactly
 * one passage, and every passage is a projection row, so a phrase in the LAST paragraph is as searchable
 * as a phrase in the first. Nothing here truncates: `planLetterSearchChunks` cuts, it does not discard.
 * The same holds for an attachment name: it is one passage, so it is indexed in full or not at all.
 *
 * SEMANTIC COVERAGE IS PER PASSAGE, AND THAT IS THE HONEST CLAIM. One `SearchDocument` row holds one
 * vector, so one vector over a 200 000-character letter would represent only as much of it as the
 * provider's input window accepts - a claim nobody could verify and this module does not make. One
 * passage per row means every vector represents text the provider actually received; the PRICE is that a
 * long letter needs several embedding calls, which is stated in the phase's report rather than hidden.
 */
export function letterSearchProjections(
  row: LetterSearchRow,
  attachments: readonly LetterAttachmentSearchRow[] = [],
  contents?: ReadonlyMap<string, LetterAttachmentContentState>
): SearchProjectionRecord[] {
  // Resolved inside the body rather than as a default parameter, so the shared empty map is read at CALL time
  // and not while the module is still initializing.
  const contentStates = contents ?? NO_CONTENT_STATES;
  const passages = letterBodyPassages(row);

  const metadata = [
    row.letterNumber ?? '',
    row.subject,
    row.category ?? '',
    letterSearchStatusLabel(row.status),
  ];

  const bodyRecords: SearchProjectionRecord[] =
    passages.length === 0
      ? // A letter with no readable body is still a letter: one passage, metadata only, exactly the shape
        // phase 1 projected - so a metadata-only search keeps working for it.
        [
          {
            entityId: letterChunkEntityId(row.id, 0),
            tenantId: row.tenantId,
            searchContent: metadata,
            sourceUpdatedAt: row.updatedAt,
          },
        ]
      : passages.map((passage, index) => ({
          entityId: letterChunkEntityId(row.id, index),
          tenantId: row.tenantId,
          searchContent: index === 0 ? [...metadata, passage] : [passage],
          sourceUpdatedAt: row.updatedAt,
        }));

  // AN ATTACHMENT WHOSE NAME YIELDS NO SEARCHABLE TEXT GETS NO PASSAGE AT ALL. The platform's own
  // `searchText_nonblank` CHECK would refuse such a row, and refusing to MINT it is the honest form of that:
  // a silent skip reported as a written row is the failure mode this avoids.
  const attachmentRecords: SearchProjectionRecord[] = attachments.flatMap((attachment) => {
    const name = letterAttachmentSearchText(attachment.fileName);
    if (name === null) return [];

    return [
      {
        // THE ATTACHMENT'S OWN ID, so identity is stable across re-indexing and a reordered relation cannot
        // overwrite one attachment's text with another's.
        entityId: letterAttachmentPassageId(row.id, attachment.id),
        // THE PARENT'S TENANT, taken from the parent row. The attachment table has no tenant column of its
        // own — its tenancy IS the letter's — so there is nothing to reconcile and nothing to guess.
        tenantId: row.tenantId,
        searchContent: [name],
        // The letter's version, not the attachment's: an attachment is immutable (no update route exists), and
        // a projection that claimed a version the letter never had would make `sourceUpdatedAt` a lie.
        sourceUpdatedAt: row.updatedAt,
      },
    ];
  });

  // THE THIRD FAMILY: the extracted TEXT of an attachment, one passage per window.
  //
  // THE TEXT ALONE, exactly as a file-name passage carries the name alone: repeating the letter's subject or
  // the attachment's name into a content passage would make the letter answerable — through the CONTENT of a
  // file — by a query about its subject, and would multiply one phrase's weight by the number of windows it
  // happens to span.
  //
  // A STATE WITH NO PASSAGES MINTS NOTHING, and that is what makes "supported but unreadable" (binary,
  // undecodable, over a limit, empty) a first-class outcome rather than a blank row: no passage exists, so no
  // lexical and no semantic arm can ever retrieve this file's text — while its NAME passage keeps working.
  const contentRecords: SearchProjectionRecord[] = attachments.flatMap((attachment) => {
    const state = contentStates.get(attachment.id);
    if (!state || state.passages.length === 0) return [];

    return state.passages.map((passage, index) => ({
      entityId: letterContentPassageId(row.id, attachment.id, index),
      tenantId: row.tenantId,
      searchContent: [passage],
      // The letter's version, for the same reason the other two families use it: the attachment row is
      // immutable, and a projection that claimed a version the letter never had would make `sourceUpdatedAt`
      // a lie the platform's staleness checks would then believe.
      sourceUpdatedAt: row.updatedAt,
    }));
  });

  return [...bodyRecords, ...attachmentRecords, ...contentRecords];
}

/**
 * What ONE extraction attempt concluded for ONE attachment, as the projection needs it.
 *
 * THREE FIELDS RATHER THAN A `string[]`, because the projection has to distinguish two failures that look
 * alike and must be handled OPPOSITELY:
 *
 *   `passages` non-empty        — project them, then prune the range from `passages.length` on;
 *   `passages` empty, `prune`   — the file DEFINITIVELY has no indexable content (unsupported, binary,
 *                                 encrypted, over a limit, empty): withdraw whatever the range holds, because
 *                                 nothing valid can be there;
 *   `passages` empty, no `prune` — a TRANSIENT failure (storage unreachable, read timed out, an internal
 *                                 error): leave the existing projection exactly as it is. Removing a valid
 *                                 projection because an object store hiccuped is the one outcome §9.4 forbids,
 *                                 and the divergence it leaves behind is what reconciliation reports.
 */
export interface LetterAttachmentContentState {
  /** The windows to project, in order. Empty when nothing was extracted. */
  readonly passages: readonly string[];
  /** Whether the range must be pruned from `passages.length` on. Always true for a DEFINITIVE outcome. */
  readonly prune: boolean;
  /** Why nothing was extracted — present exactly when `passages` is empty. Never carries content. */
  readonly reason?: AttachmentContentSkipReason;
}

/** The empty state map, as a shared frozen value so the default parameter allocates nothing per call. */
const NO_CONTENT_STATES: ReadonlyMap<string, LetterAttachmentContentState> = new Map();

/**
 * What ONE projection pass did, counted so an operator can see it without reading a log.
 *
 * `contentIndexed` and `contentSkipped` count ATTACHMENTS, not passages: "how many files became
 * content-searchable" is the question the backfill's dry run has to answer before anyone runs it, and a passage
 * count would answer a different one.
 */
export interface LetterSearchProjectionOutcome {
  /** Projection records submitted — metadata, body, file-name and content passages together. */
  readonly passages: number;
  /** Attachments that produced at least one content passage. */
  readonly contentIndexed: number;
  /** Attachments that produced none, for a reason the caller reports but never prints content for. */
  readonly contentSkipped: number;
}

/**
 * A result's title, from the AUTHORITATIVE row: the official number and the subject —
 * `AR-1405-00042 — مکاتبه با سازمان مالیاتی` — or the subject alone while the letter is a draft and
 * carries no number.
 *
 * WHY THE NUMBER IS IN THE TITLE. The card has to be distinguishable, and the number is the
 * organization's own answer to "which letter is this". It is not a leak: it is the key the sent list
 * and the detail page print, to the same people this source authorizes.
 *
 * BOUNDED BY CONSTRUCTION. The platform refuses a title longer than `MAX_SEARCH_RESULT_TITLE_LENGTH`
 * and that refusal drops the WHOLE answer for this source, so the slice is not cosmetic: a subject and
 * a number can exceed the bound together, and the title is COMPOSED here and therefore clamped here.
 * The id is the fallback, because an empty title is refused outright.
 */
export function letterSearchTitle(row: LetterSearchRow): string {
  const number = row.letterNumber?.trim() ?? '';
  const subject = row.subject.trim();
  const title = number.length > 0 ? `${number} — ${subject}` : subject;

  return (title.length > 0 ? title : row.id).slice(0, MAX_SEARCH_RESULT_TITLE_LENGTH);
}

/**
 * The snippet fields, in preference order, read from the AUTHORITATIVE row AFTER authorization.
 *
 * PASSAGE 0 GETS THE METADATA FIELDS FIRST (status, category, number), because those are what distinguishes
 * one letter from another when the match was on metadata. ANY OTHER PASSAGE GETS ITS OWN TEXT FIRST,
 * because that is the region the query actually matched: the platform builds the snippet and the highlight
 * offsets from these fields with the same builder every source uses, so returning the passage is what
 * makes the highlighted phrase visible in the card instead of an unrelated first line.
 *
 * EVERY FIELD IS BOUNDED AND THE COUNT IS BOUNDED (four, exactly `MAX_SEARCH_SNIPPET_FIELDS`). The platform
 * refuses an over-long or over-numerous set WHOLESALE - it would drop this source's whole answer - so the
 * clamp is correctness, not cosmetics. The snippet is built from `SNIPPET_LENGTH` (160) characters around
 * the match, so a 2 000-character field never reaches the client in full.
 *
 * NOTHING HERE IS HTML: `extractLetterBodyText` returns readable text, and the values are plain strings the
 * platform escapes.
 */
export function letterSearchSnippetFields(row: LetterSearchRow, chunkIndex = 0): readonly string[] {
  const status = letterSearchStatusLabel(row.status).slice(0, MAX_SEARCH_SNIPPET_FIELD_LENGTH);
  const category = (row.category ?? '').slice(0, MAX_SEARCH_SNIPPET_FIELD_LENGTH);
  const number = (row.letterNumber ?? '').slice(0, MAX_SEARCH_SNIPPET_FIELD_LENGTH);

  const passages = letterBodyPassages(row);
  const passage = passages[chunkIndex]?.slice(0, MAX_SEARCH_SNIPPET_FIELD_LENGTH);

  if (chunkIndex === 0) {
    return passage === undefined ? [status, category, number] : [status, category, number, passage];
  }

  return passage === undefined ? [status, category, number] : [passage];
}

/**
 * The snippet fields for a CONTENT-derived match: the letter's OWN metadata, and nothing from the document.
 *
 * WHY THIS EXISTS AT ALL, GIVEN THE PHASE ALLOWS A CONTENT SNIPPET. It allows one only when the platform can
 * produce it SAFELY — and here it cannot, for two independent reasons this adapter refuses to paper over:
 * reproducing the matched window would mean reading the attachment's bytes during a search (an extraction on
 * the query path, exactly what §5 forbids), or reading `SearchDocument.searchText` back (an adapter with a
 * Core handle and a result built from the index, which is the shape of an authorization bug). Neither is
 * acceptable, so a content match returns the same three bounded fields a metadata match returns: the user
 * sees WHICH letter matched, opens it, and reads the attachment under the download route's own authorization.
 *
 * THE ALTERNATIVE — omitting `snippetFields` entirely — is worse: the platform builds the card from these
 * fields and a result with none of them renders as a bare title.
 */
export function letterSearchMetadataSnippetFields(row: LetterSearchRow): readonly string[] {
  return [
    letterSearchStatusLabel(row.status).slice(0, MAX_SEARCH_SNIPPET_FIELD_LENGTH),
    (row.category ?? '').slice(0, MAX_SEARCH_SNIPPET_FIELD_LENGTH),
    (row.letterNumber ?? '').slice(0, MAX_SEARCH_SNIPPET_FIELD_LENGTH),
  ];
}

/**
 * The date the card shows: the official letter date when it is set, otherwise the instant the letter
 * was sent, otherwise when it was created.
 *
 * A FALLBACK CHAIN RATHER THAN `createdAt` ALONE, because `letterDate` is the date the organization put
 * ON the letter and is the one a person recognizes; it is optional, so a draft has none and the next
 * honest fact is used. Never `updatedAt`: an edit is not an event the card claims to show.
 *
 * Total, because `createdAt` is non-nullable by schema.
 */
export function letterSearchTimestamp(row: LetterSearchRow): Date {
  return row.letterDate ?? row.sentAt ?? row.createdAt;
}

/**
 * The stable source key.
 *
 * Exported because the WEB label map is keyed by it (a literal there, like every other client-side
 * identifier: `SEARCH_EXTERNAL_SOURCE_LABELS`) and the tests compare the two, so a rename must fail a
 * test rather than silently unlabel a result. It is a key, never a label.
 *
 * `correspondence.letter` names the module (`correspondence`) and the owner's own entity (`letter`) —
 * the same "module + owner noun" shape as `hr.leave-request`, `hr.mission-request` and
 * `hr.employee-directory`, and the noun this module's own schema and service use for the aggregate.
 */
export const CORRESPONDENCE_LETTER_SEARCH_SOURCE_KEY = 'correspondence.letter';

/** The owning module id of this source — the module's own directory name. */
export const CORRESPONDENCE_SEARCH_OWNER_MODULE_ID = 'correspondence';

/**
 * `/home/correspondence/:id` — the letter detail page, which EXISTS
 * (`apps/web/src/app/home/correspondence/[id]/page.tsx`) and is the page the module's own
 * notifications already link to. The platform composes the href and URL-encodes the id; this module
 * never builds a URL.
 */
export const CORRESPONDENCE_LETTER_SEARCH_SOURCE_ROUTE_TEMPLATE = '/home/correspondence/:id';

/**
 * `PRIMARY` — authored, intentional content, which is the platform's own stated meaning of the class
 * ("a subject, a body, a ticket title: authored, intentional content"). A letter's subject is written
 * by a person to be read, exactly like a ticket title or a survey name, so it takes the same class.
 * `SUPPORTING` is for machine-generated or weak-label rows (a conversation's group name, a
 * notification, a reminder), which a letter is not.
 */
export const CORRESPONDENCE_LETTER_SEARCH_SOURCE_WEIGHT_CLASS: SearchWeightClass = 'PRIMARY';

/**
 * THE PROJECTION ALLOWLIST, IN ONE `select`.
 *
 * Ten columns, each one justified, and NOT ONE MORE:
 *   id, tenantId      — the projection's own identity (`entityId`) and the tenant the platform scopes
 *                       by; neither is displayed.
 *   letterNumber      — the official identifier, and the field that makes the exact-number path work.
 *                       NULL while a draft carries none.
 *   subject           — the letter's title: the primary searchable content.
 *   category          — the operational free-text taxonomy the composer offers («مکاتبات اداری»,
 *                       «درخواست مرخصی»): written by the author, shown in the list, therefore safe and
 *                       useful to search.
 *   status            — projected as a DISPLAY LABEL, never as the enum member (see
 *                       `letterSearchProjection`).
 *   letterDate, sentAt, createdAt — the display date, in preference order.
 *   updatedAt         — `sourceUpdatedAt`, so the platform can tell a stale projection from a fresh one.
 *
 * Everything else on `Letter` is excluded BY CONSTRUCTION: `bodyHtml` (content), `classification`,
 * `urgency`, `senderId`, `senderRemovedAt`, `sendKey`, `sendAttempts`, `lastSendAttemptAt`,
 * `lastSendError`, `readyAt`, `cancelledAt`, `scheduledAt`, `signatureId`, `deletedAt` — and the letter's own
 * relation is never selected, so recipients, referrals, tracking and archives cannot reach the projection even
 * by accident. ATTACHMENTS now reach it (PHASE SEARCH-CORRESPONDENCE-3), but through a SEPARATE read with its
 * own three-column allowlist — `LETTER_ATTACHMENT_SEARCH_SELECT` — so the file name is the only attachment
 * value that can ever be indexed.
 */
const LETTER_SEARCH_SELECT = {
  id: true,
  tenantId: true,
  letterNumber: true,
  subject: true,
  category: true,
  status: true,
  // PHASE SEARCH-CORRESPONDENCE-2: the ONE column this phase adds, and the only reason the body is read
  // here at all. It is read to be EXTRACTED to readable text (never indexed as markup) and, at
  // authorization time, to slice the passage the caller matched so the snippet comes from the region that
  // actually answered the query. Nothing else about the body leaves this file: no raw HTML is projected,
  // serialized, logged or returned.
  bodyHtml: true,
  letterDate: true,
  sentAt: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.LetterSelect;

/**
 * The authoritative row shape this adapter is allowed to see.
 *
 * IT *DOES* CARRY THE BODY NOW, AND ONLY BECAUSE THE READ RULE ALLOWS IT. Phase 1 could claim "the body is
 * not even selected"; this phase cannot, so the guarantee is stated as what it actually is: the SELECT
 * names eleven columns — identity, tenant, the four projected metadata fields, the three date candidates,
 * `updatedAt` — plus `bodyHtml`, which is extracted to text for indexing and sliced for an authorized
 * snippet. Everything else on `Letter` (classification, urgency, sender, send key, send diagnostics,
 * signature, deletedAt) and every relation remains outside, so recipients, referrals, attachments,
 * tracking and archives still cannot reach the projection even by accident.
 */
export type LetterSearchRow = Prisma.LetterGetPayload<{ select: typeof LETTER_SEARCH_SELECT }>;

/**
 * THE ATTACHMENT PROJECTION ALLOWLIST, IN ONE `select` — three columns the projection may INDEX plus two it
 * may only REASON WITH, and each one justified.
 *
 *   id       — the stable passage identity, never indexed as text and never returned: it is the selector of
 *              the passage id, so `parseLetterPassageId` can map a passage back to the authoritative row.
 *   letterId — the RELATION, and the only thing that proves this attachment belongs to the letter a passage
 *              claims. Without it an attachment could be pinned onto a letter it was never attached to.
 *   fileName — the display name, and the only searchable value the FILE-NAME family contributes.
 *   mimeType, size — PHASE SEARCH-CORRESPONDENCE-4. Not searchable, never returned, and read for exactly one
 *              question: is this attachment's CONTENT still eligible (see `attachmentContentEligibility`)? That
 *              question is asked during authorization, on every search, where reading a file is forbidden, so
 *              it has to be answerable from columns. Declared type and byte count are the two columns that
 *              decide it, and neither changes for a row once it is written.
 *
 * WHAT IS MISSING IS THE POINT. `storageKey` (the object path — a server secret, and the reason the extraction
 * path has its OWN allowlist below), `uploadedBy` (an identity that must never decide access), and `createdAt`
 * are all absent, so a future edit to the mapper CANNOT put them in the index: it has no value to put there.
 * The same "not even selected" property phase 1 used for the letter body, applied to the one relation this
 * adapter reads.
 */
const LETTER_ATTACHMENT_SEARCH_SELECT = {
  id: true,
  letterId: true,
  fileName: true,
  // PHASE SEARCH-CORRESPONDENCE-4 adds these TWO, and for a reason that is not about indexing: they are what
  // "is this attachment's content still eligible" is decided from, and that question is asked at AUTHORIZATION
  // time on every search, where reading a file is forbidden. They are never mapped into searchable text —
  // `letterSearchProjections` reads `fileName` and nothing else from this row — and no byte of any file is
  // reachable through them.
  mimeType: true,
  size: true,
} satisfies Prisma.LetterAttachmentSelect;

/** The authoritative attachment row shape this adapter is allowed to see. */
export type LetterAttachmentSearchRow = Prisma.LetterAttachmentGetPayload<{
  select: typeof LETTER_ATTACHMENT_SEARCH_SELECT;
}>;

/**
 * THE EXTRACTION ALLOWLIST — the ONLY `select` in this adapter that names `storageKey`, and it is used by the
 * extraction path alone.
 *
 * WHY IT IS SEPARATE FROM `LETTER_ATTACHMENT_SEARCH_SELECT` INSTEAD OF A WIDER VERSION OF IT. The object path
 * is the one value in this relation that is a server secret: it is what `getUrl` signs and what the module's
 * own download route never returns. A row shape that carried it would be a row shape that could carry it into
 * a projection, a snippet or a log line, and the guarantee this phase must keep is stronger than "the mapper
 * does not currently read it" — it is "the mapper has nothing to read". So the extraction path reads its own
 * row, hands the key straight to `IStorageProvider.readObject`, and the object NEVER travels on the row the
 * projections and the authorization answer are built from.
 *
 * The remaining columns are exactly the contract `extractAttachmentContent` needs: the declared type (an input
 * to eligibility, never a conclusion) and the bytes' own length, checked against the object rather than
 * trusted from the column.
 */
const LETTER_ATTACHMENT_CONTENT_SELECT = {
  id: true,
  letterId: true,
  // PHASE SEARCH-CORRESPONDENCE-5 adds `fileName` — the display name the row already stores, read here for ONE
  // comparison and never indexed from this path: a PDF whose name says `.docx` while its row says `application/pdf`
  // is refused rather than guessed at. It is not a secret and it is not returned by this path either: the projections
  // built from the extraction carry the document's TEXT, and the name family already indexes this same value through
  // its own allowlist.
  fileName: true,
  mimeType: true,
  size: true,
  storageKey: true,
} satisfies Prisma.LetterAttachmentSelect;

/** The authoritative attachment row shape the EXTRACTION path is allowed to see, and no other path is. */
export type LetterAttachmentContentRow = Prisma.LetterAttachmentGetPayload<{
  select: typeof LETTER_ATTACHMENT_CONTENT_SELECT;
}>;

/**
 * The status display vocabulary, and it is the APPLICATION's own — the four Persian terms the
 * correspondence UI renders in `STATUS_LABELS` (`apps/web/src/lib/correspondence-api.ts`) — plus
 * `SCHEDULED`, the fifth real member of `LetterStatus`, whose wording follows the composer's own
 * scheduling language. Using the enum member would index the token `ready_to_send`, which no Persian
 * user types; inventing a synonym would index a word the product never shows.
 */
const LETTER_STATUS_SEARCH_LABELS: Record<LetterStatus, string> = {
  DRAFT: 'پیش‌نویس',
  READY_TO_SEND: 'آماده ارسال',
  SCHEDULED: 'زمان‌بندی شده',
  SENT: 'ارسال شده',
  CANCELLED: 'لغو شده',
};

/** The display term for one status. Total, because the record above is total. */
export function letterSearchStatusLabel(status: LetterStatus): string {
  return LETTER_STATUS_SEARCH_LABELS[status];
}
/* ---------------------------------------------------------------------------------------------------------
 * THE TWO OUTCOME CLASSIFIERS (PHASE SEARCH-CORRESPONDENCE-4)
 *
 * Both are module-level pure functions rather than private methods, because both answer a question about a
 * VALUE rather than about this adapter's state — and because a unit test can then pin the classification
 * without constructing a service, a port, a database or a storage provider.
 * ------------------------------------------------------------------------------------------------------ */

/**
 * Reasons why a file DEFINITIVELY has no indexable content — so whatever is in the index for it must go.
 *
 * The complement of this set is the TRANSIENT set, and the split is the whole point: `storage_unavailable`, a
 * read timeout and an internal error say nothing about the file, so a projection built from it earlier is
 * still the best evidence available and must survive. Everything in this set says the FILE ITSELF is not
 * content-searchable, which means a passage claiming otherwise is stale and wrong.
 */
const DEFINITIVE_EXTRACTION_FAILURES: ReadonlySet<AttachmentContentSkipReason> =
  new Set<AttachmentContentSkipReason>([
    ATTACHMENT_CONTENT_SKIP_REASONS.unsupported_format,
    ATTACHMENT_CONTENT_SKIP_REASONS.invalid_signature,
    ATTACHMENT_CONTENT_SKIP_REASONS.mime_mismatch,
    ATTACHMENT_CONTENT_SKIP_REASONS.size_limit_exceeded,
    ATTACHMENT_CONTENT_SKIP_REASONS.passage_limit_exceeded,
    ATTACHMENT_CONTENT_SKIP_REASONS.malformed_document,
    ATTACHMENT_CONTENT_SKIP_REASONS.encrypted_or_password_protected,
    ATTACHMENT_CONTENT_SKIP_REASONS.empty_document,
    /*
     * PHASE SEARCH-CORRESPONDENCE-5: the PDF states, split by the SAME question — does this say something about the
     * FILE, or about the ATTEMPT?
     *
     * DEFINITIVE: the document is protected, is not really a PDF, has no selectable text, has more pages or more
     * characters than this repository will ever read, or uses a feature this parser cannot process. Every one of
     * those is a property of the file, so a passage claiming otherwise is stale and must go.
     */
    ATTACHMENT_CONTENT_SKIP_REASONS.pdf_encrypted,
    ATTACHMENT_CONTENT_SKIP_REASONS.pdf_structural_invalid,
    ATTACHMENT_CONTENT_SKIP_REASONS.pdf_no_text_layer,
    ATTACHMENT_CONTENT_SKIP_REASONS.pdf_page_limit_exceeded,
    ATTACHMENT_CONTENT_SKIP_REASONS.pdf_text_item_limit_exceeded,
    ATTACHMENT_CONTENT_SKIP_REASONS.pdf_text_limit_exceeded,
    ATTACHMENT_CONTENT_SKIP_REASONS.pdf_unsupported_feature,
    ATTACHMENT_CONTENT_SKIP_REASONS.pdf_type_conflict,
    ATTACHMENT_CONTENT_SKIP_REASONS.pdf_signature_missing,
    ATTACHMENT_CONTENT_SKIP_REASONS.pdf_size_limit_exceeded,
    /*
     * PHASE SEARCH-CORRESPONDENCE-6: the DOCX states, split by the SAME question — does this say something about the
     * FILE, or about the ATTEMPT?
     *
     * DEFINITIVE: the package is macro-enabled, its entries are encrypted, its container is broken or hostile, it
     * declares an entry this policy refuses, it is not really a Word document, a part it needs is missing or is not
     * well-formed XML, it crossed a declared bound, or it carries no readable text at all. Every one of those is a
     * property of the FILE, so a passage claiming otherwise is stale and must go.
     *
     * `docx_ole_container` is here through `encrypted_or_password_protected`, which is where it maps: a legacy `.doc` and
     * a password-protected package are the same bytes, and neither will ever be content-searchable by this phase.
     */
    ATTACHMENT_CONTENT_SKIP_REASONS.docx_macro_enabled,
    ATTACHMENT_CONTENT_SKIP_REASONS.docx_encrypted,
    ATTACHMENT_CONTENT_SKIP_REASONS.docx_package_invalid,
    ATTACHMENT_CONTENT_SKIP_REASONS.docx_entry_rejected,
    ATTACHMENT_CONTENT_SKIP_REASONS.docx_unsupported_feature,
    ATTACHMENT_CONTENT_SKIP_REASONS.docx_part_missing,
    ATTACHMENT_CONTENT_SKIP_REASONS.docx_content_type_invalid,
    ATTACHMENT_CONTENT_SKIP_REASONS.docx_xml_invalid,
    ATTACHMENT_CONTENT_SKIP_REASONS.docx_no_text,
    // NOT DEFINITIVE, and deliberately absent above: `docx_parser_timeout` and `docx_parser_resource_limit` describe the
    // ATTEMPT — a budget that expired on a loaded machine, a thread that died under its heap bound — and say nothing
    // about the file. They take the transient path, exactly as a storage timeout does, so an earlier complete projection
    // survives and reconciliation reports the divergence instead of the write deleting evidence it cannot replace.
    // `docx_parser_internal_error` is absent for the same reason: it is this process failing, not this document.
  ]);

/** True when the file itself cannot be content-searchable, so its passage range must be withdrawn. */
export function isDefinitiveExtractionFailure(reason: AttachmentContentSkipReason): boolean {
  return DEFINITIVE_EXTRACTION_FAILURES.has(reason);
}

/**
 * A failed storage read, as the extraction vocabulary sees it — and as a decision about the projection.
 *
 * THE THREE CONTRACT ERRORS ARE DISTINGUISHED BECAUSE THEY MEAN DIFFERENT THINGS FOR WHAT IS ALREADY INDEXED:
 *
 *   * MISSING — the object is gone. The content it described is no longer accessible, so §9.4 requires the
 *     old passages to go immediately: `definitive: true`.
 *   * TOO LARGE — the object is bigger than this phase will ever read, which is a property of the file, not of
 *     this moment: also `definitive: true`.
 *   * TIMEOUT — says nothing about the file: `definitive: false`, and the existing projection is kept.
 *
 * ANY OTHER ERROR IS INFRASTRUCTURE and is treated as transient for that reason. What it must never be is a
 * reason to grant anything: no path here produces a passage, so a storage failure can only ever remove
 * discoverability, never create it.
 */
export function classifyStorageFailure(error: unknown): {
  readonly reason: AttachmentContentSkipReason;
  readonly definitive: boolean;
} {
  if (error instanceof StorageObjectMissingError) {
    return { reason: ATTACHMENT_CONTENT_SKIP_REASONS.storage_unavailable, definitive: true };
  }

  if (error instanceof StorageObjectTooLargeError) {
    return { reason: ATTACHMENT_CONTENT_SKIP_REASONS.size_limit_exceeded, definitive: true };
  }

  if (error instanceof StorageReadTimeoutError) {
    return { reason: ATTACHMENT_CONTENT_SKIP_REASONS.parser_timeout, definitive: false };
  }

  return { reason: ATTACHMENT_CONTENT_SKIP_REASONS.storage_unavailable, definitive: false };
}
