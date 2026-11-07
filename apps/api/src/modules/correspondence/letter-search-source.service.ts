import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  LetterClassification,
  LetterStatus,
  LetterUrgency,
  Prisma,
} from '../../generated/correspondence-client';
import { PermissionService } from '../../auth/rbac/services/permission.service';
import { Permissions } from '../../auth/rbac/constants/permissions';
import { RequestContextService } from '../../common/request-context.service';
import {
  MAX_DIRECTORY_IDS,
  USER_DIRECTORY,
  type UserDirectoryContract,
} from '../../platform/user-directory/user-directory.contract';
import {
  MAX_SEARCH_CONTENT_FIELD_LENGTH,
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
import { letterDateSearchText } from './letter-date-text';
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
  letterArchivePassageId,
  letterArchivePassageIds,
  letterAttachmentPassageId,
  letterAttachmentPassageIds,
  letterChunkEntityId,
  letterChunkRemovalIds,
  letterContentPassageId,
  letterContentRemovalIds,
  letterContentRemovalIdsFor,
  // PHASE SEARCH-CORRESPONDENCE-11: the FIFTH family. `letterDatePassageId` mints the one id, and
  // `letterDatePassageIds` is the range of one that `discard` names unconditionally.
  letterDatePassageId,
  letterDatePassageIds,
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
    private readonly storage?: IStorageProvider,

    /**
     * PHASE SEARCH-CORRESPONDENCE-7: the platform's identity port, injected OPTIONALLY, for ONE question —
     * "what is this person called?" — asked when the projection names the letter's sender and its TO/CC
     * recipients.
     *
     * WHY IT IS THE PLATFORM PORT AND NOT A RELATION. The correspondence schema deliberately holds identity
     * as a plain stable identifier (DC-CORR-01: no cross-database FK, no relation), so a display name can only
     * be resolved through this port — which is exactly what `CorrespondenceService.profilesById` already does
     * for every list, detail and timeline it renders. The search adapter asks the same service with the same
     * batched call, so a name in the index and a name on the card cannot disagree about who wrote the letter.
     *
     * WHY OPTIONAL. A graph that composes this adapter without identity — an operator backfill run on a host
     * that can reach `correspondence_db` and the object store but not the identity database — must still boot,
     * still register the source and still project every other family. With no directory bound, the projection
     * carries NO names at all rather than half a name, and `refresh` after a later run with identity restores
     * them: the projection is derived, so an incomplete derivation is repairable, and the alternative (a boot
     * failure) would take the whole module down over a display concern.
     */
    @Optional()
    @Inject(USER_DIRECTORY)
    private readonly users?: UserDirectoryContract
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
        entry.passage?.kind === 'ATTACHMENT' || entry.passage?.kind === 'CONTENT'
          ? [entry.passage.attachmentId]
          : []
      )
    );

    // ...AND ONE MORE FOR THE PERSONAL ARCHIVE, for the same "never inferred from the parent" reason.
    //
    // PHASE SEARCH-CORRESPONDENCE-7: an archive passage is authorized by the parent letter AND by the entry's OWN
    // row, because بایگانی is personal — the entry belongs to exactly one user and there may be several for one
    // letter. The question this read answers is not "does the letter have an archive" but "is this entry MINE",
    // which can only be asked of the entry.
    const archives = await this.archivesByIds(
      asked.flatMap((entry) =>
        entry.passage && entry.passage.kind === 'ARCHIVE' ? [entry.passage.archiveEntryId] : []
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

      if (passage.kind === 'ARCHIVE') {
        const entry = archives.get(passage.archiveEntryId);

        // THE STRICTEST BRANCH IN THIS ADAPTER, AND IT HAS TO BE, because it is the only family whose passage is
        // PERSONAL. The parent letter was already proved visible above; that is NOT enough here:
        //
        //   * no entry, or an entry for another letter — stale or forged, refused;
        //   * `entry.userId !== scope.userId`             — ANOTHER PERSON'S ARCHIVE. The caller may read the
        //     letter and still has no business knowing which folder a colleague filed it under, so this passage is
        //     dropped for everyone but its owner. This single comparison is why no separate source, no second
        //     registry and no new permission were needed;
        //   * `letterArchiveSearchText` returns null       — the entry was unarchived (removedAt) or sits at the
        //     root (no folder), so the projection could not have produced this passage.
        //
        // `scope.userId` is the identity the CONTEXT resolved (see `scopeFor`), never an argument of the request.
        if (!entry || entry.letterId !== passage.letterId) continue;
        if (entry.userId !== scope.userId) continue;

        const folderName = letterArchiveSearchText(entry);
        if (folderName === null) continue;

        entries.push({
          entityId,
          // The card is the LETTER: the archive entry has no page of its own, and its owner reaches it through the
          // letter's own archive view. Same aggregate id, so ten folder matches of one letter collapse to one card.
          aggregateEntityId: row.id,
          title: letterSearchTitle(row),
          // The folder name the caller matched — the caller's OWN data, exactly like an attachment's file name.
          snippetFields: [folderName],
          timestamp: letterSearchTimestamp(row),
        });
        continue;
      }

      // PHASE SEARCH-CORRESPONDENCE-11: the FIFTH family — the letter's OFFICIAL DATE.
      //
      // THE ONLY FACT THIS PASSAGE NEEDS IS THE ONE IT CAME FROM, and it is re-derived from the LIVE row rather
      // than trusted from the id: the id is `#d` and says nothing about which day it was minted for, so a passage
      // left behind by a letter whose date was CLEARED would otherwise be answered with the wrong date (or with
      // the body's first window, which is what the fallback below would do with it). `letterDateSearchText`
      // returning `null` therefore means "the projection could not have produced this passage" and the answer is
      // to drop it — the same fail-closed shape the attachment and archive branches use.
      //
      // NO SECOND READ, NO OBJECT STORE, NO INDEX READ: the date is a column on the row that was already fetched
      // and already proved visible to this actor. This is the cheapest family in the adapter, and it stays that
      // way on purpose.
      if (passage.kind === 'DATE') {
        const officialDate = letterDateSearchText(row.letterDate);
        if (officialDate === null) continue;

        entries.push({
          entityId,
          // The card is the LETTER, exactly as it is for every other fragment: the date is one fact about one
          // letter, so ten passages of a letter still collapse to one result.
          aggregateEntityId: row.id,
          title: letterSearchTitle(row),
          // The date the caller matched, in the same two spellings the projection indexes, so the highlighted
          // phrase is the value that answered the query rather than an unrelated line of the body.
          snippetFields: [officialDate],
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

    // PHASE SEARCH-CORRESPONDENCE-7: the PERSONAL ARCHIVE entries are named the same way and for the same reason —
    // the ids are derivable only while the rows exist, and no route in this module archives a DRAFT (a trashed
    // letter is a draft), so this range is normally empty. It is read anyway: a letter can be archived by one user
    // and trashed by its sender only if it is a draft, and "normally empty" is not a guarantee this adapter may
    // build a lifecycle on.
    let archives = new Map<string, LetterArchiveSearchRow[]>();
    try {
      archives = await this.archivesForLetters(unique);
    } catch (error) {
      this.logger.error(
        `Archive passages not withdrawn for ${unique.length} letter(s): ${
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
      // PHASE SEARCH-CORRESPONDENCE-7: and the fourth family — every archive entry of the letter, whoever owns it.
      // A trashed letter must leave no folder name of anybody's behind, not only the trashing caller's.
      ...letterArchivePassageIds(
        letterId,
        (archives.get(letterId) ?? []).map((entry) => entry.id)
      ),
      // PHASE SEARCH-CORRESPONDENCE-11: and the FIFTH family — the official date, named UNCONDITIONALLY because
      // it is a fixed id rather than a derivable range. Whether the letter states a date is not a question this
      // method can answer: it holds ids, not rows. Removal is idempotent, so naming a passage that was never
      // minted is a no-op, and NOT naming one that WAS minted would leave the last thing a user read about a
      // trashed letter sitting in the shared index.
      ...letterDatePassageIds(letterId),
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
   * Every user's PERSONAL ARCHIVE ENTRY for a batch of letters, keyed by letter — the projection's read.
   *
   * IT IS DELIBERATELY NOT SCOPED TO ONE USER. The projection of a letter is a single set of rows in one tenant,
   * so it must describe the letter as EVERY user's workspace holds it; the narrowing to "only the caller's own
   * entry" happens at authorization time, on every search, against the live row. Reading only the projecting
   * caller's entries would make the index depend on WHO ran the lifecycle hook — a manager's edit would silently
   * erase a colleague's folder passage.
   *
   * CHUNKED to the platform's projection bound, ordered by id so a re-run produces the same order, and batched
   * into ONE statement per chunk: no N+1.
   */
  private async archivesForLetters(
    letterIds: readonly string[]
  ): Promise<Map<string, LetterArchiveSearchRow[]>> {
    const unique = [
      ...new Set(letterIds.filter((id): id is string => typeof id === 'string' && id.length > 0)),
    ];
    const byLetter = new Map<string, LetterArchiveSearchRow[]>();
    if (unique.length === 0) return byLetter;

    for (let at = 0; at < unique.length; at += MAX_SEARCH_PROJECTION_BATCH) {
      const slice = unique.slice(at, at + MAX_SEARCH_PROJECTION_BATCH);

      const rows = await this.prisma.letterArchive.findMany({
        where: { letterId: { in: slice } },
        select: LETTER_ARCHIVE_SEARCH_SELECT,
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
   * The archive entries named by a list of entry ids — the AUTHORIZATION read, and the exact counterpart of
   * `attachmentsByIds`.
   *
   * Keyed by the ENTRY id, with the parent deliberately not part of the lookup: the passage id states which letter
   * it belongs to, and comparing that claim with the row's own `letterId` is what refuses a re-pinned entry.
   */
  private async archivesByIds(
    ids: readonly string[]
  ): Promise<Map<string, LetterArchiveSearchRow>> {
    const unique = [
      ...new Set(ids.filter((id): id is string => typeof id === 'string' && id.length > 0)),
    ];
    const byId = new Map<string, LetterArchiveSearchRow>();
    if (unique.length === 0) return byId;

    for (let at = 0; at < unique.length; at += MAX_SEARCH_PROJECTION_BATCH) {
      const slice = unique.slice(at, at + MAX_SEARCH_PROJECTION_BATCH);

      const rows = await this.prisma.letterArchive.findMany({
        where: { id: { in: slice } },
        select: LETTER_ARCHIVE_SEARCH_SELECT,
      });

      for (const row of rows) byId.set(row.id, row);
    }

    return byId;
  }

  /**
   * The display names of a letter's author and of the recipients whose identity the letter's own detail page shows
   * to EVERY viewer, keyed by letter.
   *
   * TWO FILTERS, AND BOTH ARE AUTHORIZATION RATHER THAN TASTE:
   *
   *   * `kind: { in: ['TO', 'CC'] }` is applied IN THE DATABASE. `getLetterFor` masks BCC identities from every
   *     viewer except the sender and an entitled manager, so a BCC name must never be READ into a shared
   *     projection — filtering in the query means a mapper bug cannot leak one.
   *   * the directory is consulted through the platform PORT, batched over the whole page and chunked by
   *     `MAX_DIRECTORY_IDS`. An id the directory no longer knows is normal (D2: letters survive their author)
   *     and simply resolves to no name.
   *
   * A DIRECTORY FAILURE IS NOT A PROJECTION FAILURE. If identity cannot be read, the names are omitted and every
   * other family is still projected — the same fail-soft rule the attachment and content reads follow, and the
   * same reason the projection never claims a fact it could not verify.
   */
  private async peopleForLetters(
    rows: readonly LetterSearchRow[]
  ): Promise<Map<string, LetterSearchPeople>> {
    const byLetter = new Map<string, LetterSearchPeople>();
    if (rows.length === 0) return byLetter;

    const recipientIds = new Map<string, string[]>();
    const userIds = new Set<string>(rows.map((row) => row.senderId));

    try {
      for (let at = 0; at < rows.length; at += MAX_SEARCH_PROJECTION_BATCH) {
        const slice = rows.slice(at, at + MAX_SEARCH_PROJECTION_BATCH);

        const edges = await this.prisma.letterRecipient.findMany({
          where: {
            letterId: { in: slice.map((row) => row.id) },
            // THE BCC EXCLUSION IS HERE, in the query, and it is the whole privacy argument of this read.
            kind: { in: ['TO', 'CC'] },
          },
          select: LETTER_RECIPIENT_SEARCH_SELECT,
          orderBy: [{ kind: 'asc' }, { userId: 'asc' }],
        });

        for (const edge of edges) {
          userIds.add(edge.userId);
          const bucket = recipientIds.get(edge.letterId);
          if (bucket) bucket.push(edge.userId);
          else recipientIds.set(edge.letterId, [edge.userId]);
        }
      }
    } catch (error) {
      this.logger.error(
        `Recipient names not projected for ${rows.length} letter(s): ${
          error instanceof Error ? error.message : 'unknown error'
        }`
      );
    }

    const names = await this.displayNames([...userIds]);

    for (const row of rows) {
      byLetter.set(row.id, {
        senderName: names.get(row.senderId) ?? '',
        // The ids keep the database's order (kind, then id), so re-projecting the same letter writes the same
        // string: the passage is idempotent rather than merely equivalent.
        recipientNames: (recipientIds.get(row.id) ?? [])
          .map((userId) => names.get(userId) ?? '')
          .filter((name) => name.length > 0),
      });
    }

    return byLetter;
  }

  /**
   * Display names for a set of user ids, through the platform identity port.
   *
   * An empty map when the port is not bound (see the constructor) or when the lookup fails: a projection without
   * names is incomplete but sound, and `refresh` repairs it on the next run.
   */
  private async displayNames(userIds: readonly string[]): Promise<Map<string, string>> {
    const byId = new Map<string, string>();
    if (!this.users) return byId;

    const unique = [...new Set(userIds.filter((id) => typeof id === 'string' && id.length > 0))];
    if (unique.length === 0) return byId;

    try {
      for (let at = 0; at < unique.length; at += MAX_DIRECTORY_IDS) {
        const slice = unique.slice(at, at + MAX_DIRECTORY_IDS);
        const profiles = await this.users.findProfiles(slice);

        for (const profile of profiles) {
          const name = [profile.firstName ?? '', profile.lastName ?? '']
            .map((part) => part.trim())
            .filter((part) => part.length > 0)
            .join(' ');

          if (name.length > 0) byId.set(profile.id, name);
        }
      }
    } catch (error) {
      this.logger.error(
        `Display names not projected for ${unique.length} identities: ${
          error instanceof Error ? error.message : 'unknown error'
        }`
      );
    }

    return byId;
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

    // PHASE SEARCH-CORRESPONDENCE-7: the two relation reads behind the metadata passage and the archive family,
    // each ONE statement for the whole letter batch and each FAIL-SOFT for the same reason the attachment read is:
    // a letter whose archive entries or names cannot be read is still projected as everything else it is, and a
    // stale passage it leaves behind is refused by `authorize` on the next search and reported by reconciliation.
    let archives = new Map<string, LetterArchiveSearchRow[]>();
    try {
      archives = await this.archivesForLetters(rows.map((row) => row.id));
    } catch (error) {
      this.logger.error(
        `Archive passages not projected for ${rows.length} letter(s): ${
          error instanceof Error ? error.message : 'unknown error'
        }`
      );
    }

    const people = await this.peopleForLetters(rows);

    const records = rows.flatMap((row) =>
      letterSearchProjections(row, attachments.get(row.id) ?? [], contents, {
        people: people.get(row.id),
        archives: archives.get(row.id) ?? [],
      })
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
        // PHASE SEARCH-CORRESPONDENCE-7: the ARCHIVE family IS prunable here, and unlike the name family it is
        // prunable EXACTLY — the entries were read for this very batch, so every entry that no longer carries a
        // folder name (unarchived, or filed at the root) names its own passage id and nothing else. No prefix, no
        // range, no guessing: one id per entry the authoritative rows just proved should not be indexed.
        ...(archives.get(row.id) ?? []).flatMap((entry) =>
          letterArchiveSearchText(entry) === null ? [letterArchivePassageId(row.id, entry.id)] : []
        ),
        // PHASE SEARCH-CORRESPONDENCE-11: the DATE family is prunable here EXACTLY, and unlike the archive family
        // it needs no second row to decide: the letter's own `letterDate` is the fact, so a letter whose date was
        // CLEARED names its one date passage and nothing else. Omitting this would leave a superseded date
        // searchable after the letter stopped stating it — a projection claiming a value the authoritative row no
        // longer holds, which is exactly the divergence `reconcile-correspondence-letter-search.ts` reports.
        ...(letterDateSearchText(row.letterDate) === null ? [letterDatePassageId(row.id)] : []),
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
 * The metadata fields of passage 0, and the ONE place they are decided.
 *
 * SIX FACTS OF THE LETTER, and each one is something the workspace itself shows: the official number, the
 * subject, the category the composer offers, and the three display terms the cards render as badges (status,
 * urgency, classification) — plus, since PHASE SEARCH-CORRESPONDENCE-7, the PEOPLE the letter's own detail page
 * names for every viewer of it.
 *
 * THE PEOPLE ARE ONE FIELD, NOT MANY. The platform bounds a record at `MAX_SEARCH_CONTENT_FIELDS` (eight), and
 * splitting an unbounded recipient list into fields would refuse the whole projection the moment a letter was
 * addressed to enough people — a silent, data-dependent failure. Joined into one bounded field the list is
 * indexed identically (the writer joins the fields into one `searchText` anyway) and the bound is arithmetic
 * rather than a hope.
 *
 * BLANK PARTS ARE DROPPED RATHER THAN PROJECTED. An absent number, an absent category and a default
 * urgency/classification contribute nothing, so a document carries no empty slots and the field COUNT stays well
 * below the platform's ceiling. The subject is never blank (a DB CHECK guarantees it), so the result is never
 * empty.
 */
export function letterSearchMetadataFields(
  row: LetterSearchRow,
  people: LetterSearchPeople = {}
): string[] {
  const names = [people.senderName ?? '', ...(people.recipientNames ?? [])]
    .map((name) => name.trim())
    .filter((name) => name.length > 0)
    // Deduplicated, because a letter addressed to its own author would otherwise index their name twice.
    .filter((name, index, all) => all.indexOf(name) === index)
    .join(' ')
    .slice(0, MAX_SEARCH_CONTENT_FIELD_LENGTH);

  return [
    row.letterNumber ?? '',
    row.subject,
    row.category ?? '',
    letterSearchStatusLabel(row.status),
    letterSearchUrgencyLabel(row.urgency),
    letterSearchClassificationLabel(row.classification),
    names,
  ].filter((field) => field.length > 0);
}

/**
 * The searchable text of ONE personal archive entry, or `null` when it has none.
 *
 * THREE REASONS FOR `null`, and all three are real states this domain reaches rather than defensive branches:
 *
 *   * `removedAt` is set — the user took the letter out of their archive (خروج از بایگانی). The row survives on
 *     purpose ("a visible state, not a forgotten history"), so it must project as NOTHING;
 *   * `folderId` is null — the letter is in the archive but at the ROOT, so there is no folder name and the
 *     archive page shows it under «همه پوشهها». Indexing a placeholder would invent a folder;
 *   * the folder name is blank after trimming — the column is bounded by a DB CHECK but not proven non-blank, so
 *     the same refusal `letterAttachmentSearchText` applies to a file name applies here.
 *
 * ANOTHER USER'S ENTRY IS NOT FILTERED HERE. That is authorization's job, not the mapper's: the projection is a
 * system operation over the tenant's rows, and the fact that stops a stranger reading someone else's folder name
 * is the `userId` comparison in `authorize` — one place, on every search, against the live row.
 */
export function letterArchiveSearchText(entry: LetterArchiveSearchRow): string | null {
  if (entry.removedAt !== null) return null;
  if (entry.folderId === null) return null;

  const name = entry.folder?.name?.trim() ?? '';
  return name.length > 0 ? name : null;
}

/**
 * THE RELATED FACTS A LETTER'S PROJECTION NEEDS, read by the caller and passed IN.
 *
 * Passed in rather than read here for the reason the attachment list already is: the mapper stays a PURE
 * function of its arguments — so a unit test needs no database, no directory and no Nest — and the batched reads
 * that produce these values stay in ONE place, where an N+1 cannot appear.
 */
export interface LetterSearchRelatedFacts {
  /** The sender's and the TO/CC recipients' display names, resolved through the platform identity port. */
  readonly people?: LetterSearchPeople;
  /** Every user's PERSONAL archive entry for this letter. Authorization admits only the caller's own. */
  readonly archives?: readonly LetterArchiveSearchRow[];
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
 *
 * PHASE SEARCH-CORRESPONDENCE-11 ADDS A FIFTH FAMILY, APPENDED LAST: ONE passage per letter carrying its OFFICIAL
 * DATE (`${letterId}#d`, `letterDateSearchText`). Appended rather than inserted, because the four earlier
 * families' order is compared by tests and by the operator's reconciliation script, and a new family that
 * renumbered an existing record would make two projections of one letter disagree for no reason.
 *
 * IT IS A SEPARATE PASSAGE AND NOT AN EIGHTH METADATA FIELD, and that is a design decision rather than a
 * preference. The metadata list is the seven facts the workspace shows as badges and identifiers, and it is at
 * seven of the platform's `MAX_SEARCH_CONTENT_FIELDS` (eight) — adding the date there would put EVERY letter at
 * the ceiling, so the next field anybody wanted would refuse the whole projection for every letter in every
 * tenant. A separate passage also keeps the date's tokens out of the body's `ts_rank_cd` neighbourhood and gives
 * the family its own identity to prune, which is what makes "the date was corrected" an ordinary upsert.
 */
export function letterSearchProjections(
  row: LetterSearchRow,
  attachments: readonly LetterAttachmentSearchRow[] = [],
  contents?: ReadonlyMap<string, LetterAttachmentContentState>,
  related: LetterSearchRelatedFacts = {}
): SearchProjectionRecord[] {
  // Resolved inside the body rather than as a default parameter, so the shared empty map is read at CALL time
  // and not while the module is still initializing.
  const contentStates = contents ?? NO_CONTENT_STATES;
  const passages = letterBodyPassages(row);

  const metadata = letterSearchMetadataFields(row, related.people);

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

  // THE FOURTH FAMILY: the PERSONAL ARCHIVE, one passage per entry that actually carries a folder name.
  //
  // THE TEXT IS THE FOLDER NAME ALONE — the one value the user typed and the one value the archive page shows —
  // and nothing else: no «بایگانی» prefix (which would make a generic word retrieve every archived letter in the
  // tenant), no letter subject (which would let a subject query match through a folder), and no other user's
  // folder (the entries are read per USER, and authorization only ever hands this passage to the user whose
  // entry it is).
  //
  // AN ENTRY WITH NO FOLDER MINTS NOTHING AND IS PRUNED, exactly as an attachment whose name yields no text:
  // an unarchived entry (`removedAt` stamped) and an entry filed at the root have no name to index, and a passage
  // claiming one would be a stale row that `authorize` then has to refuse on every search.
  const archiveRecords: SearchProjectionRecord[] = (related.archives ?? []).flatMap((entry) => {
    const name = letterArchiveSearchText(entry);
    if (name === null) return [];

    return [
      {
        entityId: letterArchivePassageId(row.id, entry.id),
        // THE PARENT'S TENANT, taken from the parent row: `LetterArchive` has no tenant column of its own — its
        // tenancy IS the letter's — so there is nothing to reconcile and nothing to guess.
        tenantId: row.tenantId,
        searchContent: [name],
        sourceUpdatedAt: row.updatedAt,
      },
    ];
  });

  // THE FIFTH FAMILY: the letter's OFFICIAL DATE, one passage, and only when the letter states one.
  //
  // NO DATE, NO PASSAGE — and that is what keeps the family honest for every artifact this domain actually
  // produces: a DRAFT carries no official date (the column is nullable and the composer sends `null` until a
  // human fills the field in), so minting a row with blank text would fail the platform's own non-blank CHECK
  // per-row while the batch reported success. `letterDateSearchText` answering `null` is therefore a REFUSAL,
  // exactly as it is for an attachment whose name sanitizes to nothing.
  //
  // THE TEXT IS THE DATE AND NOTHING ELSE: no letter number, no subject, no status. Repeating the metadata into
  // this passage would make a date query — or a date-shaped token inside any query — retrieve the letter through
  // the family that answers a different question, and would put the letter's vocabulary at a second position in
  // the vector space it already occupies.
  const dateText = letterDateSearchText(row.letterDate);
  const dateRecords: SearchProjectionRecord[] =
    dateText === null
      ? []
      : [
          {
            entityId: letterDatePassageId(row.id),
            // The parent's tenant, like every other family: a date has no tenancy of its own.
            tenantId: row.tenantId,
            searchContent: [dateText],
            // The letter's version. A corrected date is a new version of the letter, and the platform's staleness
            // check compares this column against the row's `updatedAt`, so a projection that claimed otherwise
            // would be reported as stale forever.
            sourceUpdatedAt: row.updatedAt,
          },
        ];

  return [...bodyRecords, ...attachmentRecords, ...contentRecords, ...archiveRecords, ...dateRecords];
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
 * `/admin/correspondence/:id` — the letter detail page, which EXISTS in the web app this release is
 * deployed with (`apps/web/src/app/admin/correspondence/[id]/page.tsx`) and is the page this module's
 * own inbox results already link to (`correspondence-inbox.source.ts`). The platform composes the href
 * and URL-encodes the id; this module never builds a URL.
 *
 * PHASE SEARCH-CORRESPONDENCE-10A — WHY THIS IS `/admin` AND NOT `/home`. The web app's authenticated
 * route tree moves to `/home/**` only in an UNCOMMITTED working-tree change (the ui-redesign), so at
 * this commit — and in every deployed web image (`erp-web`, `aria864-web:rc4`, `aria85-web:8.5.0`) —
 * `/admin/correspondence/<id>` is the only page that answers: `/home/correspondence/<id>` is a 404, and
 * the deployed API's own `SEARCH_ROUTES` still compose `/admin/**` for every platform source. A card
 * that navigates to a 404 is worse than no card, and a single response that mixes `/admin/**` and
 * `/home/**` destinations is broken whichever web image is deployed. This constant therefore states
 * the page that exists; when the `/home` tree lands as a COMMITTED web change together with
 * `src/search/search-routes.ts`, it flips to `/home/correspondence/:id` in that same commit.
 */
export const CORRESPONDENCE_LETTER_SEARCH_SOURCE_ROUTE_TEMPLATE = '/admin/correspondence/:id';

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
  // PHASE SEARCH-CORRESPONDENCE-7: the two OPERATIONAL STATES the workspace itself filters by and renders as
  // badges on every card (`URGENCY_LABELS` / `CLASSIFICATION_LABELS` in `apps/web/src/lib/correspondence-api.ts`).
  // They are projected as their display terms, never as enum members, for the same reason the status is: nobody
  // types `CRITICAL`. Both are read here and nowhere else on this row.
  urgency: true,
  classification: true,
  // PHASE SEARCH-CORRESPONDENCE-7: the sender's IDENTITY, not their identity's CONTENT. It is never indexed and
  // never returned: it is the key this adapter resolves a display NAME with, through the same platform port the
  // module's own lists use. Without the column the projection could not name the author of a letter at all, and
  // "find the letter X sent me" — the most common thing an inbox is searched for — would stay impossible.
  senderId: true,
  // PHASE SEARCH-CORRESPONDENCE-2: the ONE column this phase adds, and the only reason the body is read
  // here at all. It is read to be EXTRACTED to readable text (never indexed as markup) and, at
  // authorization time, to slice the passage the caller matched so the snippet comes from the region that
  // actually answered the query. Nothing else about the body leaves this file: no raw HTML is projected,
  // serialized, logged or returned.
  bodyHtml: true,
  // PHASE SEARCH-CORRESPONDENCE-11: the OFFICIAL DATE, and it is read for TWO facts now. It was already the
  // first candidate of the card's display date (`letterSearchTimestamp`); since this phase it is ALSO the text of
  // the date passage (`letterDateSearchText` → `${letterId}#d`). Nothing about the column changes, and nothing
  // else becomes readable through it: the passage carries the Jalali day and no other value from this row.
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
/**
 * THE PERSONAL-ARCHIVE ALLOWLIST (PHASE SEARCH-CORRESPONDENCE-7), and every column is load-bearing.
 *
 *   id        — the passage identity (`#f<id>`), never indexed as text.
 *   letterId  — the RELATION. The passage id states which letter it belongs to, and comparing that claim with
 *               the row's own `letterId` is what refuses a forged or re-pinned entry.
 *   userId    — THE AUTHORIZATION FACT, and the reason this family can exist at all: بایگانی is personal, so
 *               the only caller who may receive this passage is the user whose entry it is.
 *   folderId, removedAt — the two columns that decide whether the passage SHOULD exist: an entry that was
 *               unarchived (`removedAt`) or that sits at the root (`folderId === null`) has no folder name,
 *               so it must be projected as nothing and pruned.
 *   folder.name — the ONE searchable value this family contributes.
 *
 * WHAT IS ABSENT: `archivedAt` (a date nobody searches for — the card already shows the letter's own date),
 * and every other user's entry is never *returned* by this adapter (authorization drops it); it is only read
 * here, in the projection, which is a system operation over the tenant's own rows.
 */
const LETTER_ARCHIVE_SEARCH_SELECT = {
  id: true,
  letterId: true,
  userId: true,
  folderId: true,
  removedAt: true,
  folder: { select: { name: true } },
} satisfies Prisma.LetterArchiveSelect;

/** The authoritative archive entry shape the projection and the authorization answer are built from. */
export type LetterArchiveSearchRow = Prisma.LetterArchiveGetPayload<{
  select: typeof LETTER_ARCHIVE_SEARCH_SELECT;
}>;

/**
 * THE RECIPIENT-NAME ALLOWLIST (PHASE SEARCH-CORRESPONDENCE-7) — three columns, and the filter is the point.
 *
 * `kind` is read because it is an AUTHORIZATION INPUT, not a display value: `CorrespondenceService.getLetterFor`
 * hides BCC identities from everyone except the sender (and an entitled manager over an ordinary letter), so a
 * BCC recipient's name must never reach the shared projection — a TO recipient would then be able to find the
 * letter by the name of somebody whose existence the module deliberately does not tell them. The query below
 * filters to `TO` and `CC` IN THE DATABASE, so a BCC name is not merely dropped by the mapper: it is never read.
 */
const LETTER_RECIPIENT_SEARCH_SELECT = {
  letterId: true,
  userId: true,
  kind: true,
} satisfies Prisma.LetterRecipientSelect;

/** One recipient edge, as the name projection reads it. */
export type LetterRecipientSearchRow = Prisma.LetterRecipientGetPayload<{
  select: typeof LETTER_RECIPIENT_SEARCH_SELECT;
}>;

/**
 * The display names that belong to a letter's metadata passage: the author, and the recipients the letter's own
 * detail page shows to EVERY viewer of it.
 *
 * `recipientNames` is empty rather than absent, so a caller never has to distinguish "no recipients" from
 * "recipients could not be resolved".
 */
export interface LetterSearchPeople {
  readonly senderName?: string;
  readonly recipientNames?: readonly string[];
}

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

/**
 * The urgency display vocabulary — `URGENCY_LABELS` in `apps/web/src/lib/correspondence-api.ts`, verbatim.
 *
 * THE DEFAULT CARRIES NO TOKEN, DELIBERATELY. `NORMAL` is the absence of a state, not a state: appending «عادی»
 * to every letter in the tenant would add one word to the whole corpus, make «عادی» a query that returns
 * everything, and change no result for anybody. The three non-default members are exactly the words the composer
 * offers and the badge renders, so a person who read «فوری» on a card and types it finds that letter.
 */
const LETTER_URGENCY_SEARCH_LABELS: Record<LetterUrgency, string> = {
  NORMAL: '',
  IMPORTANT: 'مهم',
  URGENT: 'فوری',
  CRITICAL: 'خیلی فوری',
};

/** The display term for one urgency, or `''` for the default. Total, because the record above is total. */
export function letterSearchUrgencyLabel(urgency: LetterUrgency): string {
  return LETTER_URGENCY_SEARCH_LABELS[urgency];
}

/**
 * The classification display vocabulary — `CLASSIFICATION_LABELS` in the same client module, verbatim, and with
 * the same "the default carries no token" rule as the urgency map.
 *
 * INDEXING «محرمانه» DOES NOT WIDEN ANYTHING. The label is a property of the LETTER, shown as a badge to every
 * caller the letter's own detail page admits (participants, and a manager only when `visibleLetterWhere` and the
 * confidential grant already admit them), so this token is only ever retrievable by somebody already looking at
 * the classified letter. It is NOT an entitlement: a manager without `correspondence.confidential.read` cannot
 * reach the row at all, whatever the index says about it.
 */
const LETTER_CLASSIFICATION_SEARCH_LABELS: Record<LetterClassification, string> = {
  NORMAL: '',
  CONFIDENTIAL: 'محرمانه',
  SECRET: 'سری',
};

/** The display term for one classification, or `''` for the default. */
export function letterSearchClassificationLabel(classification: LetterClassification): string {
  return LETTER_CLASSIFICATION_SEARCH_LABELS[classification];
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
    /*
     * PHASE SEARCH-CORRESPONDENCE-8: the XLSX states, split by the SAME question — does this say something about the
     * FILE, or about the ATTEMPT?
     *
     * DEFINITIVE: the workbook is macro-enabled, its entries are encrypted, its container is broken or hostile, it
     * declares an entry this policy refuses, it is larger than this phase will read, it is not really a spreadsheet, a
     * part it needs is missing or is not well-formed XML, it depends on another workbook, or it carries no readable cell
     * text at all. Every one of those is a property of the FILE, so a passage claiming otherwise is stale and must go.
     *
     * `xlsx_ole_container` is here through `encrypted_or_password_protected`, which is where it maps: a legacy `.xls` and
     * a password-protected package are the same bytes, and neither will ever be content-searchable by this phase.
     *
     * `xlsx_parser_timeout`, `xlsx_parser_resource_limit` and `xlsx_parser_internal_error` are ABSENT for the DOCX
     * reasons and the same ones: they describe the attempt, so an earlier complete projection is still the best evidence
     * available and must survive.
     */
    ATTACHMENT_CONTENT_SKIP_REASONS.xlsx_macro_enabled,
    ATTACHMENT_CONTENT_SKIP_REASONS.xlsx_encrypted,
    ATTACHMENT_CONTENT_SKIP_REASONS.xlsx_package_invalid,
    ATTACHMENT_CONTENT_SKIP_REASONS.xlsx_entry_rejected,
    ATTACHMENT_CONTENT_SKIP_REASONS.xlsx_limit_exceeded,
    ATTACHMENT_CONTENT_SKIP_REASONS.xlsx_unsupported_feature,
    ATTACHMENT_CONTENT_SKIP_REASONS.xlsx_part_missing,
    ATTACHMENT_CONTENT_SKIP_REASONS.xlsx_content_type_invalid,
    ATTACHMENT_CONTENT_SKIP_REASONS.xlsx_relationship_invalid,
    ATTACHMENT_CONTENT_SKIP_REASONS.xlsx_external_relationship,
    ATTACHMENT_CONTENT_SKIP_REASONS.xlsx_xml_invalid,
    ATTACHMENT_CONTENT_SKIP_REASONS.xlsx_no_text,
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
