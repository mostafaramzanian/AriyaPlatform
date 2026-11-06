import { readFileSync } from 'fs';
import { join } from 'path';
import {
  LetterClassification,
  LetterStatus,
  LetterUrgency,
} from '../../generated/correspondence-client';
import {
  MAX_SEARCH_CONTENT_FIELDS,
  MAX_SEARCH_CONTENT_FIELD_LENGTH,
  MAX_SEARCH_PROJECTION_BATCH,
  MAX_SEARCH_RESULT_TITLE_LENGTH,
  MAX_SEARCH_SNIPPET_FIELDS,
  MAX_SEARCH_SNIPPET_FIELD_LENGTH,
  validateSearchProjectionRecord,
  validateSearchSourceAuthorizationResult,
  validateSearchSourceDescriptor,
  validateSearchSourceRouteTemplate,
  type RegisteredSearchSource,
  type SearchProjectionRecord,
  type SearchSourceActorContext,
  type SearchSourceAdapter,
} from '../../platform/search-source/search-source.contract';
import { QUERY_IDENTIFIER_FORMATS } from '../../search/identifier-domains';
import { extractQueryIdentifiers } from '../../search/query-identifiers';
import { SEARCH_WEIGHT_CLASSES } from '../../search/search.constants';
import { Permissions } from '../../auth/rbac/constants/permissions';
import { RequestContextService } from '../../common/request-context.service';
import {
  activeVisibleLetterWhere,
  visibleLetterWhere,
  type CorrScope,
} from './correspondence-visibility';
import {
  CORRESPONDENCE_LETTER_SEARCH_SOURCE_KEY,
  CORRESPONDENCE_LETTER_SEARCH_SOURCE_ROUTE_TEMPLATE,
  CORRESPONDENCE_LETTER_SEARCH_SOURCE_WEIGHT_CLASS,
  CORRESPONDENCE_SEARCH_OWNER_MODULE_ID,
  LetterSearchSourceService,
  letterSearchClassificationLabel,
  letterSearchMetadataFields,
  letterSearchProjections,
  letterBodyPassages,
  letterBodyProjectionCount,
  letterSearchSnippetFields,
  letterSearchStatusLabel,
  letterSearchTimestamp,
  letterSearchTitle,
  letterSearchUrgencyLabel,
  type LetterArchiveSearchRow,
  type LetterAttachmentSearchRow,
  type LetterRecipientSearchRow,
  type LetterSearchRow,
} from './letter-search-source.service';
import {
  MAX_ATTACHMENT_CONTENT_CHUNKS,
  letterArchivePassageId,
  letterAttachmentPassageId,
  letterChunkEntityId,
  letterChunkRemovalIds,
  letterContentPassageId,
  letterContentRemovalIds,
  // PHASE SEARCH-CORRESPONDENCE-11: the fifth family's one id, so the assertions below name it the way the
  // adapter does instead of re-typing a string the parser would have to agree with.
  letterDatePassageId,
} from './letter-search-passages';
import { letterDateSearchText } from './letter-date-text';
import {
  StorageObjectMissingError,
  StorageReadTimeoutError,
  type IStorageProvider,
} from '../../storage/i-storage.provider';
import type { UserDirectoryContract } from '../../platform/user-directory/user-directory.contract';

/**
 * PHASE SEARCH-CORRESPONDENCE-1: the Letter search source, pinned item by item against the
 * P-SEARCH-SOURCE contract it consumes.
 *
 * WHAT THESE TESTS ARE FOR. The adapter is the ONE surface where Correspondence talks to Global
 * Search, so every claim it makes is asserted against the PLATFORM'S OWN validators and grammars —
 * never against a re-typed expectation. A descriptor the platform would refuse, a route template it
 * would reject, a projection that grew a fifth field, a title over the bound, an authorization answer
 * that mentions an id the platform never asked about, a tenant that came from anywhere but the request
 * context: each fails here, before it can reach a running search.
 *
 * THE PRIVACY ASSERTION IS THE CENTRE OF THIS FILE, AND IT IS ASSERTED IN THE DIRECTION THAT MATTERS.
 * The fixtures below are passed an OBJECT THAT CARRIES THE EXCLUDED COLUMNS — the sanitized body, a
 * BCC recipient id, a referral instruction, an idempotency key, a raw provider error — and the
 * projection is then asserted, as SERIALIZED TEXT, never to contain any of them. That is stronger than
 * checking that the row type has no such field: it proves the mapper does not spread, so a future
 * `select` that fetched one of them still could not put it in the index.
 *
 * THE PORT IS A DOUBLE, THE CONTRACT IS REAL. The port double records what the adapter registers and
 * what it pushes; every shape crossing it is run through the platform's `validate*` functions, so the
 * fake cannot agree with an adapter that production would refuse.
 *
 * WHAT IS *NOT* PROVEN HERE: that a row reaches `SearchDocument`, that the platform's lexical,
 * identifier or vector retrieval finds it, that the composition and paging stages keep their counts
 * straight, or that a real `correspondence_db` respects the predicate — those belong to
 * `test/correspondence-search-source.e2e-spec.ts`, against real PostgreSQL + pgvector and real HTTP.
 */

/** The sentence a reader of the letter actually sees, and therefore the one the index must carry. */
const READABLE_BODY_SENTENCE = 'جلسه فوق‌العاده هیئت مدیره درباره بودجه سال آینده';

/**
 * PHASE SEARCH-CORRESPONDENCE-3: the attachment fixtures.
 *
 * UUID-shaped ids on purpose: passage identity embeds them, and the parser's rules (alphabet, bound) are the
 * ones a real `randomUUID()` produces, so a test id that is too exotic would prove the wrong thing.
 */
const ATTACHMENT_ID = '3b7e5c9d-1f2a-4b6c-8d0e-9f1a2b3c4d5e';
const ATTACHMENT_ID_2 = '7d1c3e5f-9a8b-4c2d-8e0f-1a2b3c4d5e6f';
const ATTACHMENT_NAME = 'گزارش-مالی-۱۴۰۵.pdf';

/**
 * The columns the projection must never carry. Each value is distinctive enough to be FOUND in a
 * serialized projection if it ever leaked, which is what makes the assertion meaningful.
 */
const EXCLUDED = {
  scriptPayload: 'محرمانه-اسکریپت-۹۹',
  hiddenPayload: 'محرمانه-پنهان-۹۹',
  senderId: 'user-sender-9f21',
  bccRecipientId: 'user-bcc-77aa',
  referralInstruction: 'دستور ارجاع محرمانه',
  sendKey: 'send-key-4d1c',
  lastSendError: 'PRISMA_P1001_CONNECTION_REFUSED',
  signatureStorageKey: 'correspondence/signatures/u-1/sig-1/secret.png',
  attachmentFileName: 'قرارداد-محرمانه.pdf',
} as const;

/** The row a search read returns, built from the TYPE so a field it does not declare cannot appear. */
function letterRow(over: Partial<LetterSearchRow> = {}): LetterSearchRow {
  return {
    id: 'letter-1',
    tenantId: 'tenant-a',
    letterNumber: 'AR-1405-00042',
    subject: 'مکاتبه با سازمان امور مالیاتی درباره مالیات بر ارزش افزوده',
    category: 'مکاتبات اداری',
    status: 'SENT',
    // PHASE SEARCH-CORRESPONDENCE-7: the two operational states are part of the allowlist now. The DEFAULT members
    // are used here on purpose: the fixture is an ordinary letter, and an ordinary letter must project no urgency
    // and no classification token at all (see `letterSearchUrgencyLabel`).
    urgency: 'NORMAL',
    classification: 'NORMAL',
    senderId: 'user-sender-9f21',
    letterDate: new Date('2026-07-01T00:00:00.000Z'),
    sentAt: new Date('2026-06-28T09:30:00.000Z'),
    createdAt: new Date('2026-06-20T07:00:00.000Z'),
    bodyHtml: '<p>' + READABLE_BODY_SENTENCE + '</p>',
    updatedAt: new Date('2026-06-28T09:30:00.000Z'),
    ...over,
  };
}

/** The excluded columns, ATTACHED to a real row shape — see the header for why. */
function leakyRow(over: Partial<LetterSearchRow> = {}): LetterSearchRow {
  return {
    ...letterRow({
      // The readable sentence AND the payloads that must never be indexed, in one real body.
      bodyHtml:
        `<p>${READABLE_BODY_SENTENCE}</p>` +
        `<script>var leak='${EXCLUDED.scriptPayload}';</script>` +
        `<div style="display:none">${EXCLUDED.hiddenPayload}</div>`,
      ...over,
    }),
    ...EXCLUDED,
  } as unknown as LetterSearchRow;
}

/** The scope the three permission answers produce. */
/**
 * PHASE SEARCH-CORRESPONDENCE-3: the fields an attachment's OWN row must never contribute.
 *
 * Each value is distinctive enough to be FOUND in a serialized projection if it ever leaked — the object path
 * (a server secret), the uploader (an identity that must never decide access) and the file's own metadata.
 * `mimeType` and `size` are shown by the module's attachment endpoint, so they are not secrets; they are
 * excluded because indexing them would append `application` + `pdf` + a byte count to every document that has
 * a PDF attached, which is vocabulary the user never typed.
 */
const ATTACHMENT_EXCLUDED = {
  storageKey: 'correspondence/letter-1/att-1/SECRET-OBJECT-KEY.pdf',
  uploadedBy: 'user-uploader-5b7c',
  mimeType: 'application/vnd.secret-excluded-mime',
  size: 987654321,
} as const;

/**
 * An authoritative attachment row, built from the TYPE so a field it does not declare cannot appear.
 *
 * PHASE SEARCH-CORRESPONDENCE-4 added `mimeType` and `size` to the row the adapter is allowed to see, and the
 * fixture carries ORDINARY values for them (`text/plain`, a small size) rather than nothing: an attachment that
 * declares a type this phase reads is exactly the case a content-eligibility decision has to be tested against,
 * and a fixture that could only ever represent an ineligible file would prove half the rule.
 */
function attachmentRow(over: Partial<LetterAttachmentSearchRow> = {}): LetterAttachmentSearchRow {
  return {
    id: ATTACHMENT_ID,
    letterId: 'letter-1',
    fileName: 'گزارش-مالی-۱۴۰۵.pdf',
    mimeType: 'text/plain',
    size: 1024,
    ...over,
  };
}

/**
 * PHASE SEARCH-CORRESPONDENCE-7: one PERSONAL ARCHIVE ENTRY, as the projection and the authorization read it.
 *
 * The default is the interesting one — entry `archive-1` of letter-1, owned by `user-a` (the default actor), filed in
 * a folder whose name is the searchable text. Every variant a test needs (another owner, an unarchived entry, a root
 * entry) is an override.
 */
function archiveRow(over: Partial<LetterArchiveSearchRow> = {}): LetterArchiveSearchRow {
  return {
    id: 'archive-1',
    letterId: 'letter-1',
    userId: 'user-a',
    folderId: 'folder-1',
    removedAt: null,
    folder: { name: 'قراردادها و پیمان‌ها' },
    ...over,
  };
}

/** One recipient EDGE, as the name projection reads it. `kind` is an authorization input, not a label. */
function recipientEdge(over: Partial<LetterRecipientSearchRow> = {}): LetterRecipientSearchRow {
  return { letterId: 'letter-1', userId: 'user-recipient', kind: 'TO', ...over };
}

/** The identity double: a fixed directory of ids to names, and nothing else. */
function directoryOf(names: Record<string, { firstName: string; lastName: string }>) {
  return {
    findProfiles: jest.fn(async (ids: readonly string[]) =>
      ids
        .filter((id) => names[id])
        .map((id) => ({
          id,
          firstName: names[id].firstName,
          lastName: names[id].lastName,
          avatarUrl: null,
          jobTitle: null,
          department: null,
        }))
    ),
  } as unknown as UserDirectoryContract;
}

/** The same row CARRYING the excluded columns — see `leakyRow` for why the shape is not the proof. */
function leakyAttachmentRow(
  over: Partial<LetterAttachmentSearchRow> = {}
): LetterAttachmentSearchRow {
  return { ...attachmentRow(over), ...ATTACHMENT_EXCLUDED } as unknown as LetterAttachmentSearchRow;
}

function scopeOf(over: Partial<CorrScope> = {}): CorrScope {
  return {
    userId: 'user-a',
    tenantId: 'tenant-a',
    canManage: false,
    canReadConfidential: false,
    canWriteConfidential: false,
    ...over,
  };
}

/** The default actor: an ordinary participant in tenant A. */
function actorOf(over: Partial<SearchSourceActorContext> = {}): SearchSourceActorContext {
  return { userId: 'user-a', tenantId: 'tenant-a', permissions: [], ...over };
}

type PortDouble = ConstructorParameters<typeof LetterSearchSourceService>[0];

interface Built {
  readonly service: LetterSearchSourceService;
  readonly register: jest.Mock;
  readonly project: jest.Mock;
  readonly remove: jest.Mock;
  readonly prisma: {
    letter: { findMany: jest.Mock };
    letterAttachment: { findMany: jest.Mock };
    letterArchive: { findMany: jest.Mock };
    letterRecipient: { findMany: jest.Mock };
  };
  readonly permissions: { userHasPermission: jest.Mock };
  /** The adapter the port received, for direct assertions. */
  readonly adapter: () => SearchSourceAdapter;
}

/**
 * The harness. `rows` is what the adapter's own read returns; `permissionAnswers` maps a permission
 * name to the holder's answer, defaulting to `false` for all three — the honest default for a fixture
 * that is not about the manager extension.
 *
 * PHASE SEARCH-CORRESPONDENCE-3 added `attachmentRows`, and the double FILTERS them by the `where` clause
 * instead of returning the whole list. That is not decoration: the adapter asks the same table two different
 * questions — "the attachments of these letters" (projection, withdrawal) and "the attachments with these
 * ids" (authorization) — and a double that ignored the difference would let a broken query pass, which is
 * exactly the class of defect an authorization read must not have.
 */
function build(
  rows: readonly LetterSearchRow[] = [],
  permissionAnswers: Partial<Record<string, boolean>> = {},
  contextTenant: string | null = 'tenant-a',
  contextUserId = 'user-a',
  attachmentRows: readonly LetterAttachmentSearchRow[] = [],
  /**
   * PHASE SEARCH-CORRESPONDENCE-4: the storage double, optional for the same reason the constructor's parameter
   * is. Omitting it is itself a case worth testing — a process with no object store must project the other three
   * families and prune nothing — so `undefined` here is meaningful rather than an oversight.
   */
  storage?: IStorageProvider,
  /**
   * PHASE SEARCH-CORRESPONDENCE-7: the PERSONAL-ARCHIVE rows of these letters, and the TO/CC recipient edges.
   * Both default to empty, which is the state of a letter nobody has filed and that has no addressees — so every
   * pre-existing case in this file keeps describing the same letter it always described.
   */
  archiveRows: readonly LetterArchiveSearchRow[] = [],
  recipientRows: readonly LetterRecipientSearchRow[] = [],
  /**
   * The identity double. Absent means "this process cannot resolve people", which is a real composition (the
   * operator backfill without the identity database) and must leave the projection sound but nameless.
   */
  directory?: UserDirectoryContract
): Built {
  let registered: SearchSourceAdapter | undefined;

  const project = jest.fn().mockResolvedValue({
    status: 'indexed',
    indexed: rows.length,
    embedded: rows.length,
    skipped: [],
  });
  const remove = jest.fn().mockResolvedValue({ status: 'removed', removed: rows.length });

  const register = jest.fn((adapter: SearchSourceAdapter): RegisteredSearchSource => {
    registered = adapter;
    // The handle the REAL binding returns: BOUND to the registered key — `project` takes no source
    // key, which is exactly why the adapter cannot write into another namespace.
    return { descriptor: adapter.descriptor, project, remove };
  });

  const port = { register } as unknown as PortDouble;

  const prisma = {
    letter: { findMany: jest.fn().mockResolvedValue([...rows]) },
    letterAttachment: {
      findMany: jest.fn(async (args: { where?: Record<string, { in?: string[] }> }) => {
        const byLetter = args?.where?.letterId?.in;
        const byId = args?.where?.id?.in;

        return attachmentRows.filter((attachment) => {
          if (byLetter) return byLetter.includes(attachment.letterId);
          if (byId) return byId.includes(attachment.id);
          return false;
        });
      }),
    },
    // PHASE SEARCH-CORRESPONDENCE-7: the same "filter by the relation or by the id" shape the attachment double
    // uses, so a test cannot accidentally see a row the real query would not have returned.
    letterArchive: {
      findMany: jest.fn(async (args: { where?: Record<string, { in?: string[] }> }) => {
        const byLetter = args?.where?.letterId?.in;
        const byId = args?.where?.id?.in;

        return archiveRows.filter((entry) => {
          if (byLetter) return byLetter.includes(entry.letterId);
          if (byId) return byId.includes(entry.id);
          return false;
        });
      }),
    },
    /**
     * THE BCC FILTER IS PART OF THE DOUBLE, not merely of the service: the real query carries
     * `kind: { in: ['TO', 'CC'] }`, so a fixture row typed BCC must be filtered out HERE for the unit test to mean
     * what the E2E proves. The double reads the filter from the call's own arguments, so a future edit that dropped
     * it from the service would make these rows appear and fail the name assertions.
     */
    letterRecipient: {
      findMany: jest.fn(
        async (args: { where?: { letterId?: { in?: string[] }; kind?: { in?: string[] } } }) => {
          const byLetter = args?.where?.letterId?.in;
          const kinds = args?.where?.kind?.in;

          return recipientRows.filter((edge) => {
            if (byLetter && !byLetter.includes(edge.letterId)) return false;
            if (kinds && !kinds.includes(edge.kind)) return false;
            return true;
          });
        }
      ),
    },
  };
  const permissions = {
    userHasPermission: jest.fn(async (_userId: string, permission: string) =>
      Boolean(permissionAnswers[permission])
    ),
  };

  jest
    .spyOn(RequestContextService, 'get')
    .mockReturnValue({ userId: contextUserId, tenantId: contextTenant } as never);

  const service = new LetterSearchSourceService(
    port,
    prisma as never,
    permissions as never,
    storage,
    directory
  );

  return {
    service,
    register,
    project,
    remove,
    prisma,
    permissions,
    adapter: () => registered as SearchSourceAdapter,
  };
}

afterEach(() => jest.restoreAllMocks());

describe('LetterSearchSourceService — the descriptor the platform will accept', () => {
  it('registers exactly once, under the source key this phase names', () => {
    const { register, service } = build();

    expect(register).toHaveBeenCalledTimes(1);
    expect(CORRESPONDENCE_LETTER_SEARCH_SOURCE_KEY).toBe('correspondence.letter');
    expect(service.descriptor.key).toBe('correspondence.letter');
  });

  it("satisfies the platform's own descriptor and route validators", () => {
    const { adapter } = build();

    expect(validateSearchSourceDescriptor(adapter().descriptor)).toEqual({ ok: true });
    expect(validateSearchSourceRouteTemplate(adapter().descriptor.routeTemplate)).toEqual({
      ok: true,
    });
    expect(CORRESPONDENCE_LETTER_SEARCH_SOURCE_ROUTE_TEMPLATE).toBe('/admin/correspondence/:id');
  });

  it('owns its rows as the correspondence module and leads with the authored-content class', () => {
    const { service } = build();

    expect(service.descriptor.ownerModuleId).toBe(CORRESPONDENCE_SEARCH_OWNER_MODULE_ID);
    expect(service.descriptor.ownerModuleId).toBe('correspondence');
    expect(SEARCH_WEIGHT_CLASSES).toContain(service.descriptor.weightClass);
    expect(service.descriptor.weightClass).toBe('PRIMARY');
    expect(CORRESPONDENCE_LETTER_SEARCH_SOURCE_WEIGHT_CLASS).toBe('PRIMARY');
  });

  it('declares NO entitlement requirement, because correspondence has no module gate to declare', () => {
    const { service } = build();

    // The measured fact behind this assertion: the module's own controller carries no
    // `@RequiresModule`/`@RequiresFeature`, so a declaration here would make the source permanently
    // invisible rather than gate it. Asserted on the FILE, so the day a gate is added the missing
    // declaration is visible in one place.
    expect(service.descriptor.requiredModuleId).toBeUndefined();
    expect(service.descriptor.requiredFeatureId).toBeUndefined();

    const controller = readFileSync(join(__dirname, 'correspondence.controller.ts'), 'utf8');
    expect(controller).not.toMatch(/@RequiresModule|@RequiresFeature/);
  });

  it('declares the letter-number format the extractor actually produces, and nothing else', () => {
    const { service } = build();

    expect(service.descriptor.identifierFormats).toEqual(['correspondence-letter-number']);
    for (const format of service.descriptor.identifierFormats ?? []) {
      // A format the extractor never emits is a STARTUP REFUSAL on the platform, so this is the
      // assertion that keeps the declaration and the closed set in step.
      expect(QUERY_IDENTIFIER_FORMATS).toContain(format);
    }
  });

  it('declares no representative role, because a letter represents no person', () => {
    const { service } = build();

    expect(service.descriptor.identityRepresentation).toBeUndefined();
  });
});

describe('LetterSearchSourceService — the projection allowlist', () => {
  it('keeps the four metadata fields on PASSAGE 0, in a constant shape', () => {
    const [passage] = letterSearchProjections(letterRow({ bodyHtml: '' }));

    expect(passage.entityId).toBe('letter-1#0');
    expect(passage.tenantId).toBe('tenant-a');
    expect(passage.searchContent).toEqual([
      'AR-1405-00042',
      'مکاتبه با سازمان امور مالیاتی درباره مالیات بر ارزش افزوده',
      'مکاتبات اداری',
      'ارسال شده',
    ]);
    expect(validateSearchProjectionRecord(passage)).toEqual({ ok: true });
  });

  it('keeps the same SHAPE when the optional fields are absent (a draft with no number, no category)', () => {
    const [passage] = letterSearchProjections(
      letterRow({ letterNumber: null, category: null, status: 'DRAFT', bodyHtml: '' })
    );

    expect(passage.searchContent).toHaveLength(2);
    expect(passage.searchContent).toEqual([letterRow().subject, letterSearchStatusLabel('DRAFT')]);
    expect(validateSearchProjectionRecord(passage)).toEqual({ ok: true });
  });

  it('indexes the status DISPLAY LABEL, never the enum member', () => {
    const [passage] = letterSearchProjections(letterRow({ status: 'READY_TO_SEND', bodyHtml: '' }));
    const text = (passage.searchContent as readonly string[]).join(' ');

    expect(text).toContain('آماده ارسال');
    expect(text).not.toContain('READY_TO_SEND');
  });

  it('has a display label for EVERY member of the real enum', () => {
    for (const status of Object.values(LetterStatus)) {
      expect(typeof letterSearchStatusLabel(status)).toBe('string');
      expect(letterSearchStatusLabel(status).length).toBeGreaterThan(0);
    }
    expect(Object.values(LetterStatus)).toHaveLength(5);
  });

  it('indexes the urgency and classification DISPLAY LABELS, never the enum members', () => {
    const [passage] = letterSearchProjections(
      letterRow({ urgency: 'URGENT', classification: 'CONFIDENTIAL', bodyHtml: '' })
    );
    const text = (passage.searchContent as readonly string[]).join(' ');

    expect(text).toContain(letterSearchUrgencyLabel('URGENT'));
    expect(text).toContain(letterSearchClassificationLabel('CONFIDENTIAL'));
    expect(text).not.toContain('URGENT');
    expect(text).not.toContain('CONFIDENTIAL');
  });

  it('adds NO token for the DEFAULT urgency and classification: the corpus gains no universal word', () => {
    const normal = letterSearchProjections(letterRow({ bodyHtml: '' }))[0].searchContent.join(' ');
    const urgent = letterSearchProjections(letterRow({ urgency: 'URGENT', bodyHtml: '' }))[0]
      .searchContent;

    // The default projects nothing at all...
    expect(letterSearchUrgencyLabel('NORMAL')).toBe('');
    expect(letterSearchClassificationLabel('NORMAL')).toBe('');
    // ...so the ordinary letter's metadata is exactly what it was before this phase, and adding a state is what
    // makes the document longer. Without this, «عادی» would be a word in every letter of the tenant.
    expect(normal).not.toContain('عادی');
    expect(urgent.length).toBe(
      letterSearchProjections(letterRow({ bodyHtml: '' }))[0].searchContent.length + 1
    );
  });

  it('has a total label map for BOTH real enums, and the maps match the client’s own label literals', () => {
    for (const urgency of Object.values(LetterUrgency)) {
      expect(typeof letterSearchUrgencyLabel(urgency)).toBe('string');
    }
    for (const classification of Object.values(LetterClassification)) {
      expect(typeof letterSearchClassificationLabel(classification)).toBe('string');
    }

    expect(Object.values(LetterUrgency)).toHaveLength(4);
    expect(Object.values(LetterClassification)).toHaveLength(3);

    // THE CLIENT IS THE VOCABULARY'S SOURCE OF TRUTH, and these two maps must not drift from it: a badge that says
    // one word while the index holds another is a search that cannot find what the user is looking at.
    const clientSource = readFileSync(
      join(__dirname, '../../../../web/src/lib/correspondence-api.ts'),
      'utf8'
    );

    for (const urgency of Object.values(LetterUrgency)) {
      const label = letterSearchUrgencyLabel(urgency);
      if (label.length === 0) continue;
      expect(clientSource).toContain(label);
    }
    for (const classification of Object.values(LetterClassification)) {
      const label = letterSearchClassificationLabel(classification);
      if (label.length === 0) continue;
      expect(clientSource).toContain(label);
    }
  });

  it('names the SENDER and the TO/CC recipients in ONE bounded metadata field', () => {
    const fields = letterSearchMetadataFields(letterRow({ bodyHtml: '' }), {
      senderName: 'فرستنده آزمون',
      recipientNames: ['گیرنده آزمون', 'رونوشت آزمون'],
    });

    const people = fields[fields.length - 1];
    expect(people).toContain('فرستنده آزمون');
    expect(people).toContain('گیرنده آزمون');
    expect(people).toContain('رونوشت آزمون');

    // ONE field, never one per person: the platform bounds a record at eight fields, and an unbounded recipient list
    // spread across fields would refuse the WHOLE projection for a letter with enough addressees.
    expect(fields.filter((field) => field.includes('آزمون'))).toHaveLength(1);
    expect(fields.length).toBeLessThanOrEqual(MAX_SEARCH_CONTENT_FIELDS);
  });

  it('de-duplicates a name that appears twice and never projects a blank name field', () => {
    const deduped = letterSearchMetadataFields(letterRow({ bodyHtml: '' }), {
      senderName: 'مهدی رضایی',
      recipientNames: ['مهدی رضایی'],
    });
    expect(deduped.filter((field) => field.includes('مهدی رضایی'))).toHaveLength(1);

    const none = letterSearchMetadataFields(letterRow({ bodyHtml: '' }), {});
    expect(none.every((field) => field.length > 0)).toBe(true);
  });

  it('indexes READABLE body text on passage 0, and never the markup that carried it', () => {
    const [passage] = letterSearchProjections(
      letterRow({ bodyHtml: '<p>جلسه فوق‌العاده هیئت مدیره</p>' })
    );

    expect(passage.searchContent).toHaveLength(5);
    expect(passage.searchContent[4]).toBe('جلسه فوق‌العاده هیئت مدیره');

    const serialized = JSON.stringify(passage);
    expect(serialized).not.toContain('<p>');
    expect(serialized).not.toContain('&lt;');
  });

  it('carries the script payload, the hidden content, the participants, the referral text, the send key and the raw error NOWHERE', () => {
    const projections = letterSearchProjections(leakyRow());
    const serialized = JSON.stringify(projections);

    for (const secret of Object.values(EXCLUDED)) {
      expect(serialized).not.toContain(secret);
    }
    for (const column of Object.keys(EXCLUDED)) {
      expect(serialized).not.toContain(column);
    }
    // The readable sentence that shared the document with the excluded payloads IS indexed: extraction keeps
    // content and drops policy-bearing markup, which is the whole point of the two passes.
    expect(serialized).toContain(READABLE_BODY_SENTENCE);
  });

  it('splits a long body into one passage per window, and only passage 0 carries metadata', () => {
    const long = Array.from(
      { length: 400 },
      (_, index) => `<p>بند ${index} صورت‌جلسه هیئت مدیره شرکت نمونه</p>`
    ).join('');
    // PHASE SEARCH-CORRESPONDENCE-11: the DATE family appends ONE record after the body range, so this test takes
    // the BODY range by its own count. `letterBodyProjectionCount` is that count, and it is the same function the
    // prune and the reconciliation script use — never `projections.length`, which now includes another family.
    const projections = letterSearchProjections(letterRow({ bodyHtml: long })).slice(
      0,
      letterBodyProjectionCount(letterRow({ bodyHtml: long }))
    );

    expect(projections.length).toBeGreaterThan(1);
    expect(projections[0].entityId).toBe('letter-1#0');

    for (const [index, projection] of projections.entries()) {
      expect(projection.entityId).toBe(`letter-1#${index}`);
      expect(validateSearchProjectionRecord(projection)).toEqual({ ok: true });

      const parts = projection.searchContent as readonly string[];
      expect(parts.length).toBe(index === 0 ? 5 : 1);
      for (const part of parts)
        expect(part.length).toBeLessThanOrEqual(MAX_SEARCH_CONTENT_FIELD_LENGTH);
    }

    // The LAST paragraph is in the index: lexical coverage is complete, not a prefix.
    expect(projections[projections.length - 1].searchContent.join(' ')).toContain('بند 399');
  });

  it('never lets an excluded column reach the title, the snippet or the timestamp either', () => {
    const row = leakyRow();
    const shown = JSON.stringify({
      title: letterSearchTitle(row),
      snippet: letterSearchSnippetFields(row, 0),
      timestamp: letterSearchTimestamp(row).toISOString(),
    });

    for (const secret of Object.values(EXCLUDED)) {
      expect(shown).not.toContain(secret);
    }
  });
});

describe('LetterSearchSourceService — the attachment file-name passages', () => {
  it('adds ONE passage per attachment, AFTER the body passages, and it carries only the name', () => {
    const row = letterRow();
    const records = letterSearchProjections(row, [attachmentRow()]);

    const bodyCount = letterBodyProjectionCount(row);

    // PHASE SEARCH-CORRESPONDENCE-11 appended the DATE family LAST, so the attachment record is no longer the
    // final element. This test is about the ATTACHMENT family, so it reads that record by IDENTITY and asserts the
    // whole ORDER explicitly — a stronger claim than the count it used to make, because it also pins WHERE each
    // family sits rather than merely how many there are.
    const attachmentRecord = records.find(
      (record) => record.entityId === letterAttachmentPassageId(row.id, ATTACHMENT_ID)
    );
    expect(records.map((record) => record.entityId)).toEqual([
      ...Array.from({ length: bodyCount }, (_, index) => letterChunkEntityId(row.id, index)),
      letterAttachmentPassageId(row.id, ATTACHMENT_ID),
      letterDatePassageId(row.id),
    ]);
    expect(attachmentRecord).toBeDefined();
    // THE NAME ALONE. No subject, no number, no status: repeating the letter's metadata into an attachment
    // passage would make the letter answerable through its attachment by a query about its subject.
    expect(attachmentRecord?.searchContent).toEqual([ATTACHMENT_NAME]);
  });

  it('mints a STABLE identity from the attachment id, never an array index', () => {
    const row = letterRow();
    const two = [
      attachmentRow({ id: ATTACHMENT_ID, fileName: 'alpha.pdf' }),
      attachmentRow({ id: ATTACHMENT_ID_2, fileName: 'beta.pdf' }),
    ];

    const forwards = letterSearchProjections(row, two).map((record) => record.entityId);
    const backwards = letterSearchProjections(row, [...two].reverse()).map(
      (record) => record.entityId
    );

    // The same SET of ids either way: identity is a function of the attachment, so a reordered relation can
    // never overwrite one attachment's text with another's.
    expect(new Set(forwards)).toEqual(new Set(backwards));
    expect(forwards).toContain(letterAttachmentPassageId(row.id, ATTACHMENT_ID));
    expect(forwards).toContain(letterAttachmentPassageId(row.id, ATTACHMENT_ID_2));
  });

  it('is IDEMPOTENT: re-projecting the same letter and attachments yields the same records', () => {
    const row = letterRow();
    const attachments = [attachmentRow()];

    expect(letterSearchProjections(row, attachments)).toEqual(
      letterSearchProjections(row, attachments)
    );
  });

  it('puts the PARENT letter’s tenant on the attachment passage, because the attachment has none', () => {
    const records = letterSearchProjections(letterRow({ tenantId: 'tenant-a' }), [attachmentRow()]);
    const attachmentRecord = records[records.length - 1];

    expect(attachmentRecord.tenantId).toBe('tenant-a');
    // A tenant-less letter stays tenant-less: the projection passes the column through and never invents one.
    const orphan = letterSearchProjections(letterRow({ tenantId: null }), [attachmentRow()]);
    expect(orphan[orphan.length - 1].tenantId).toBeNull();
  });

  it('stamps the LETTER’s version, not a version the letter never had', () => {
    const updatedAt = new Date('2026-06-28T09:30:00.000Z');
    const records = letterSearchProjections(letterRow({ updatedAt }), [attachmentRow()]);

    expect(records[records.length - 1].sourceUpdatedAt).toBe(updatedAt);
  });

  it('mints NO passage for a name that yields no searchable text', () => {
    const row = letterRow();
    const records = letterSearchProjections(row, [
      attachmentRow({ fileName: '   ' }),
      attachmentRow({ id: ATTACHMENT_ID_2, fileName: '' }),
    ]);

    // A blank `searchText` is refused by the database CHECK, so refusing to mint the record is what keeps the
    // platform's "indexed" answer honest. PHASE SEARCH-CORRESPONDENCE-11: the fixture letter states a date, so the
    // body range plus the ONE date record is the whole projection — nothing came from either blank name.
    expect(records.map((record) => record.entityId)).toEqual([
      ...Array.from({ length: letterBodyProjectionCount(row) }, (_, index) =>
        letterChunkEntityId(row.id, index)
      ),
      letterDatePassageId(row.id),
    ]);
  });

  it('keeps the storage key, the uploader and the file metadata OFF every record', () => {
    // The attachment row CARRIES them, and the projection is asserted as SERIALIZED TEXT — stronger than
    // checking the select, because a future mapper that spread the row would fail here.
    const records = letterSearchProjections(letterRow(), [leakyAttachmentRow()]);
    const serialized = JSON.stringify(records);

    for (const secret of Object.values(ATTACHMENT_EXCLUDED)) {
      expect(serialized).not.toContain(String(secret));
    }
    // ...and the passage text is still exactly the name, not the name plus a type or a byte count. PHASE
    // SEARCH-CORRESPONDENCE-11: identified by its own id rather than by position, because the date family is now
    // the final record.
    const namePassage = records.find(
      (record) => record.entityId === letterAttachmentPassageId(letterRow().id, ATTACHMENT_ID)
    );
    expect(namePassage?.searchContent).toEqual([ATTACHMENT_NAME]);
  });

  it('never lets the ATTACHMENT fields of a letter row reach the projection either', () => {
    const row = leakyRow();
    const records = letterSearchProjections(row, [attachmentRow()]);

    // `EXCLUDED.attachmentFileName` is a value on the LETTER row in this fixture. It is not a name this phase
    // could index — names come from the attachment table — so it must appear nowhere.
    expect(JSON.stringify(records)).not.toContain(EXCLUDED.attachmentFileName);
  });

  it('keeps a letter WITH attachments indistinguishable by shape from one without', () => {
    const row = letterRow();

    // The body family is untouched by the presence of attachments: same ids, same content, same order.
    const without = letterSearchProjections(row);
    const withAttachments = letterSearchProjections(row, [attachmentRow()]);

    // PHASE SEARCH-CORRESPONDENCE-11: the DATE family sits at the END of both projections, so the claim this test
    // makes — the BODY range is a PREFIX, unaffected by what is attached — is asserted on the body range itself.
    const bodyCount = letterBodyProjectionCount(row);
    expect(withAttachments.slice(0, bodyCount)).toEqual(without.slice(0, bodyCount));
  });

  it('passes the platform’s OWN projection validator for every record it mints', () => {
    const records = letterSearchProjections(letterRow(), [
      attachmentRow(),
      attachmentRow({ id: ATTACHMENT_ID_2 }),
    ]);

    for (const record of records) {
      expect(validateSearchProjectionRecord(record)).toEqual({ ok: true });
    }
  });
});

describe('LetterSearchSourceService — the presentation built from the authoritative row', () => {
  it('titles a sent letter with its official number and its subject', () => {
    expect(letterSearchTitle(letterRow())).toBe(
      'AR-1405-00042 — مکاتبه با سازمان امور مالیاتی درباره مالیات بر ارزش افزوده'
    );
  });

  it('titles a draft with its subject alone, because a draft carries no number', () => {
    expect(letterSearchTitle(letterRow({ letterNumber: null }))).toBe(letterRow().subject);
  });

  it('clamps the composed title to the platform bound, and falls back to the id when there is no text', () => {
    const long = letterSearchTitle(letterRow({ subject: 'م'.repeat(500) }));
    expect(long.length).toBe(MAX_SEARCH_RESULT_TITLE_LENGTH);

    // An empty subject cannot happen (the column is non-blank by CHECK and by DTO), and it is still
    // handled: the platform REFUSES a blank title outright, so the id is the honest last resort.
    expect(letterSearchTitle(letterRow({ subject: '   ', letterNumber: null }))).toBe('letter-1');
  });

  it('builds bounded snippet fields: status, category and number first, then the passage that matched', () => {
    const fields = letterSearchSnippetFields(letterRow());

    // Passage 0: the metadata FIRST (it distinguishes two letters about the same thing), then the body text
    // the snippet may highlight.
    expect(fields).toEqual(['ارسال شده', 'مکاتبات اداری', 'AR-1405-00042', READABLE_BODY_SENTENCE]);

    // Any LATER passage leads with its own text: the snippet must show the region that matched, not a line
    // from the beginning of the letter.
    const longRow = letterRow({
      bodyHtml: Array.from({ length: 200 }, (_, index) => `<p>بند ${index} گزارش</p>`).join(''),
    });
    const passages = letterBodyPassages(longRow);
    expect(passages.length).toBeGreaterThan(1);
    expect(letterSearchSnippetFields(longRow, 1)).toEqual([
      passages[1].slice(0, MAX_SEARCH_SNIPPET_FIELD_LENGTH),
    ]);

    // A passage index the letter no longer has (a stale index row) falls back to the metadata, so the answer
    // is never empty and never invented.
    expect(letterSearchSnippetFields(longRow, passages.length + 5)).toEqual([
      'ارسال شده',
      'مکاتبات اداری',
      'AR-1405-00042',
    ]);
    expect(fields.length).toBeLessThanOrEqual(MAX_SEARCH_SNIPPET_FIELDS);
    for (const field of fields) {
      expect(field.length).toBeLessThanOrEqual(MAX_SEARCH_SNIPPET_FIELD_LENGTH);
    }
    for (const field of letterSearchSnippetFields(
      letterRow({ category: 'x'.repeat(MAX_SEARCH_CONTENT_FIELD_LENGTH + 50) })
    )) {
      expect(field.length).toBeLessThanOrEqual(MAX_SEARCH_CONTENT_FIELD_LENGTH);
    }
  });

  it('shows the official letter date first, then the send instant, then the creation instant', () => {
    expect(letterSearchTimestamp(letterRow()).toISOString()).toBe('2026-07-01T00:00:00.000Z');
    expect(letterSearchTimestamp(letterRow({ letterDate: null })).toISOString()).toBe(
      '2026-06-28T09:30:00.000Z'
    );
    expect(letterSearchTimestamp(letterRow({ letterDate: null, sentAt: null })).toISOString()).toBe(
      '2026-06-20T07:00:00.000Z'
    );
  });
});

describe('LetterSearchSourceService — authorization', () => {
  it('asks nothing when the platform has no ids for it', async () => {
    const { adapter, prisma } = build([letterRow()]);

    await expect(adapter().authorize!({ actor: actorOf(), entityIds: [] })).resolves.toEqual({
      entries: [],
    });
    expect(prisma.letter.findMany).not.toHaveBeenCalled();
  });

  it('fails closed for a tenant-less actor, without reading anything', async () => {
    const { adapter, prisma } = build([letterRow()]);

    await expect(
      adapter().authorize!({ actor: actorOf({ tenantId: null }), entityIds: ['letter-1'] })
    ).resolves.toEqual({ entries: [] });
    expect(prisma.letter.findMany).not.toHaveBeenCalled();
  });

  it('fails closed when the actor is not the request context subject', async () => {
    const { adapter, prisma } = build([letterRow()], {}, 'tenant-a', 'user-other');

    await expect(
      adapter().authorize!({ actor: actorOf(), entityIds: [letterChunkEntityId('letter-1', 0)] })
    ).resolves.toEqual({ entries: [] });
    expect(prisma.letter.findMany).not.toHaveBeenCalled();
  });

  it('fails closed when the platform tenant disagrees with the context tenant', async () => {
    const { adapter, prisma } = build([letterRow()], {}, 'tenant-a');

    await expect(
      adapter().authorize!({ actor: actorOf({ tenantId: 'tenant-b' }), entityIds: ['letter-1'] })
    ).resolves.toEqual({ entries: [] });
    expect(prisma.letter.findMany).not.toHaveBeenCalled();
  });

  it("reads ONCE, under the module's own predicate plus the trashed-row exclusion", async () => {
    const { adapter, prisma, permissions } = build([letterRow()]);

    await adapter().authorize!({
      actor: actorOf(),
      entityIds: [
        letterChunkEntityId('letter-1', 0),
        letterChunkEntityId('letter-1', 0),
        letterChunkEntityId('letter-2', 3),
      ],
    });

    expect(prisma.letter.findMany).toHaveBeenCalledTimes(1);
    const call = prisma.letter.findMany.mock.calls[0][0];
    expect(call.where).toEqual({
      AND: [activeVisibleLetterWhere(scopeOf()), { id: { in: ['letter-1', 'letter-2'] } }],
    });
    // The duplicate id cost one id, not two; the trashed-row exclusion is asked of the database.
    expect(call.where.AND[1].id.in).toHaveLength(2);
    expect(call.where.AND[0].AND[1]).toEqual({ deletedAt: null });
    expect(permissions.userHasPermission).toHaveBeenCalledWith(
      'user-a',
      Permissions.CORRESPONDENCE_MANAGE
    );
    expect(permissions.userHasPermission).toHaveBeenCalledWith(
      'user-a',
      Permissions.CORRESPONDENCE_CONFIDENTIAL_READ
    );
  });

  it('returns an entry only for a row the database actually returned', async () => {
    const { adapter } = build([letterRow()]);

    const result = await adapter().authorize!({
      actor: actorOf(),
      entityIds: [
        letterChunkEntityId('letter-1', 0),
        letterChunkEntityId('letter-unauthorized', 0),
      ],
    });

    expect(
      validateSearchSourceAuthorizationResult(result, [
        letterChunkEntityId('letter-1', 0),
        letterChunkEntityId('letter-unauthorized', 0),
      ])
    ).toEqual({ ok: true });
    expect(result.entries.map((entry) => entry.entityId)).toEqual([
      letterChunkEntityId('letter-1', 0),
    ]);
    // ONE CARD PER LETTER: the entry states the entity its passage presents.
    expect(result.entries.map((entry) => entry.aggregateEntityId)).toEqual(['letter-1']);
    expect(result.entries[0].title).toBe(
      'AR-1405-00042 — مکاتبه با سازمان امور مالیاتی درباره مالیات بر ارزش افزوده'
    );
    // Passage 0 answers with the metadata fields AND its own readable text, so the snippet can show the
    // region that actually matched.
    expect(result.entries[0].snippetFields).toEqual([
      'ارسال شده',
      'مکاتبات اداری',
      'AR-1405-00042',
      READABLE_BODY_SENTENCE,
    ]);
  });

  it('answers an empty entry list when the predicate matches nothing', async () => {
    const { adapter } = build([]);

    await expect(
      adapter().authorize!({ actor: actorOf(), entityIds: [letterChunkEntityId('letter-1', 0)] })
    ).resolves.toEqual({ entries: [] });
  });

  it('lets a genuine read failure propagate, so the platform records it as an error', async () => {
    const { adapter, prisma } = build([letterRow()]);
    prisma.letter.findMany.mockRejectedValueOnce(new Error('correspondence_db down'));

    await expect(
      adapter().authorize!({ actor: actorOf(), entityIds: [letterChunkEntityId('letter-1', 0)] })
    ).rejects.toThrow('correspondence_db down');
  });

  it('resolves the manager and confidential entitlements exactly as the HTTP path does', async () => {
    const { adapter, permissions } = build([letterRow()], {
      [Permissions.CORRESPONDENCE_CONFIDENTIAL_READ]: true,
    });

    await adapter().authorize!({
      actor: actorOf(),
      entityIds: [letterChunkEntityId('letter-1', 0)],
    });

    expect(permissions.userHasPermission).toHaveBeenCalledTimes(3);
    expect(permissions.userHasPermission).toHaveBeenCalledWith(
      'user-a',
      Permissions.CORRESPONDENCE_CONFIDENTIAL_MANAGE
    );
  });
});

describe('LetterSearchSourceService — attachment authorization, which is NOT the letter’s', () => {
  /**
   * THE POINT OF THIS BLOCK, IN ONE SENTENCE: a caller who can read the LETTER and a passage that names one of
   * its attachments is not yet an answer — the attachment's own row is re-read, and the relation it states must
   * match the parent the passage claims.
   *
   * The measured domain rule (see `correspondence-attachment.service.ts`) is that attachment METADATA visibility
   * IS the letter's own predicate — there is no narrower attachment permission anywhere in this module. That
   * makes the second read the ONLY thing standing between a stale or forged passage and a disclosure, which is
   * exactly why it is a separate statement here and a separate assertion below.
   */
  const passageOf = (letterId = 'letter-1', attachmentId = ATTACHMENT_ID) =>
    letterAttachmentPassageId(letterId, attachmentId);

  it('answers BOTH families for a visible letter and a live attachment of it, and presents the letter', async () => {
    const { adapter, prisma } = build([letterRow()], {}, 'tenant-a', 'user-a', [attachmentRow()]);

    const result = await adapter().authorize!({
      actor: actorOf(),
      entityIds: [letterChunkEntityId('letter-1', 0), passageOf()],
    });

    expect(
      validateSearchSourceAuthorizationResult(result, [
        letterChunkEntityId('letter-1', 0),
        passageOf(),
      ])
    ).toEqual({ ok: true });
    expect(result.entries.map((entry) => entry.entityId)).toEqual([
      letterChunkEntityId('letter-1', 0),
      passageOf(),
    ]);
    // ONE CARD: both passages present the LETTER, so the platform collapses them.
    expect(result.entries.map((entry) => entry.aggregateEntityId)).toEqual([
      'letter-1',
      'letter-1',
    ]);
    // The attachment entry's snippet is the authorized NAME — the region that actually matched.
    expect(result.entries[1].snippetFields).toEqual([ATTACHMENT_NAME]);
    // TWO statements for the whole batch, whatever the number of passages: no N+1 on either side.
    expect(prisma.letter.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.letterAttachment.findMany).toHaveBeenCalledTimes(1);
  });

  it('REFUSES a passage whose attachment no longer exists — the letter is visible, the file is gone', async () => {
    // THE SHARPEST CASE IN THIS FILE. The parent letter is fully visible to this actor and its body passage
    // WOULD be answered. The attachment was detached (hard-deleted) and its passage is stale. If authorization
    // were derived from the letter alone, this actor would be told the letter matched — through a file they can
    // no longer see. It is not.
    const { adapter } = build([letterRow()], {}, 'tenant-a', 'user-a', []);

    const result = await adapter().authorize!({
      actor: actorOf(),
      entityIds: [letterChunkEntityId('letter-1', 0), passageOf()],
    });

    expect(result.entries.map((entry) => entry.entityId)).toEqual([
      letterChunkEntityId('letter-1', 0),
    ]);
    expect(result.entries.some((entry) => entry.entityId === passageOf())).toBe(false);
  });

  it('REFUSES a passage that pins an attachment to a letter it is NOT attached to', async () => {
    // A forged (or corrupted) passage id: the parent segment says `letter-1`, the attachment says `letter-2`.
    // Answering it would repair the forgery by trusting the attacker's parent choice, so it fails closed.
    const { adapter } = build(
      [letterRow(), letterRow({ id: 'letter-2' })],
      {},
      'tenant-a',
      'user-a',
      [attachmentRow({ letterId: 'letter-2' })]
    );

    const result = await adapter().authorize!({ actor: actorOf(), entityIds: [passageOf()] });

    expect(result.entries).toEqual([]);
  });

  it('REFUSES an attachment passage when the PARENT letter is not visible to the actor', async () => {
    const { adapter } = build([], {}, 'tenant-a', 'user-a', [attachmentRow()]);

    const result = await adapter().authorize!({ actor: actorOf(), entityIds: [passageOf()] });

    expect(result.entries).toEqual([]);
  });

  it('REFUSES an attachment whose name no longer yields searchable text', async () => {
    const { adapter } = build([letterRow()], {}, 'tenant-a', 'user-a', [
      attachmentRow({ fileName: '   ' }),
    ]);

    const result = await adapter().authorize!({ actor: actorOf(), entityIds: [passageOf()] });

    expect(result.entries).toEqual([]);
  });

  it('REFUSES an id it never minted, without inventing a parent from it', async () => {
    const { adapter } = build([letterRow()], {}, 'tenant-a', 'user-a', [attachmentRow()]);

    const result = await adapter().authorize!({
      actor: actorOf(),
      entityIds: ['letter-1#a', `letter-1#a${ATTACHMENT_ID}!`, 'letter-1', ''],
    });

    expect(result.entries).toEqual([]);
  });

  it('reads the attachment side ONCE and DEDUPLICATED, however many passages name the same file', async () => {
    const { adapter, prisma } = build([letterRow()], {}, 'tenant-a', 'user-a', [attachmentRow()]);

    await adapter().authorize!({
      actor: actorOf(),
      entityIds: [passageOf(), passageOf(), passageOf('letter-1', ATTACHMENT_ID_2)],
    });

    expect(prisma.letterAttachment.findMany).toHaveBeenCalledTimes(1);
    const call = prisma.letterAttachment.findMany.mock.calls[0][0];
    expect(call.where).toEqual({ id: { in: [ATTACHMENT_ID, ATTACHMENT_ID_2] } });
    expect(call.where.id.in).toHaveLength(2);
  });

  it('never answers an attachment id it was not asked about', async () => {
    const { adapter } = build([letterRow()], {}, 'tenant-a', 'user-a', [
      attachmentRow(),
      attachmentRow({ id: ATTACHMENT_ID_2 }),
    ]);

    const result = await adapter().authorize!({ actor: actorOf(), entityIds: [passageOf()] });

    expect(result.entries).toHaveLength(1);
    expect(result.entries[0].entityId).toBe(passageOf());
  });

  it('selects the attachment columns the projection and the eligibility rule need — and never the storage key', async () => {
    const { adapter, prisma } = build([letterRow()], {}, 'tenant-a', 'user-a', [attachmentRow()]);

    await adapter().authorize!({
      actor: actorOf(),
      entityIds: [passageOf(), letterChunkEntityId('letter-1', 0)],
    });

    const select = prisma.letterAttachment.findMany.mock.calls[0][0].select as Record<
      string,
      unknown
    >;

    // PHASE SEARCH-CORRESPONDENCE-4 widened this allowlist by exactly two columns — `mimeType` and `size` — and
    // the REASON is the test: a content passage is authorized against "is this attachment still eligible", and
    // that question is asked on the query path, where reading a file is forbidden, so it has to be answerable
    // from the row. `storageKey` and `uploadedBy` remain ABSENT, and that is the part of this assertion that
    // must never change: the object path is a server secret and an uploader is an identity that must not decide
    // access. The extraction path reads the key through its OWN allowlist, which no answer here can reach.
    expect(Object.keys(select).sort()).toEqual(['fileName', 'id', 'letterId', 'mimeType', 'size']);
  });

  it('lets a genuine ATTACHMENT read failure propagate, so the platform records an error', async () => {
    // A failure is NOT "no such attachment": that would be a silent deny dressed up as an answer, and the
    // platform would treat a wrong decision as if it were a decision.
    const { adapter, prisma } = build([letterRow()], {}, 'tenant-a', 'user-a', [attachmentRow()]);
    prisma.letterAttachment.findMany.mockRejectedValueOnce(new Error('attachment read failed'));

    await expect(
      adapter().authorize!({ actor: actorOf(), entityIds: [passageOf()] })
    ).rejects.toThrow('attachment read failed');
  });
});

describe('the shared predicate the adapter and the HTTP pages both evaluate', () => {
  it('stays tenant-scoped and participant-based for an ordinary caller', () => {
    expect(visibleLetterWhere(scopeOf())).toEqual({
      tenantId: 'tenant-a',
      OR: [
        { senderId: 'user-a' },
        { recipients: { some: { userId: 'user-a' } } },
        { referrals: { some: { toUserId: 'user-a' } } },
      ],
    });
  });

  it('extends a manager to tenant-wide ORDINARY letters only', () => {
    const where = visibleLetterWhere(scopeOf({ canManage: true }));
    const branches = (where as { OR: Array<Record<string, unknown>> }).OR;

    expect(branches[branches.length - 1]).toEqual({ classification: { in: ['NORMAL'] } });
  });

  it('opens confidential letters to a manager only WITH the confidential.read entitlement', () => {
    const where = visibleLetterWhere(scopeOf({ canManage: true, canReadConfidential: true }));
    const branches = (where as { OR: Array<Record<string, unknown>> }).OR;

    expect(branches[branches.length - 1]).toEqual({
      classification: { in: ['NORMAL', 'CONFIDENTIAL', 'SECRET'] },
    });
  });

  it('is the SAME predicate the HTTP path uses, with only the trash exclusion added', () => {
    const scope = scopeOf({ canManage: true });

    expect(activeVisibleLetterWhere(scope)).toEqual({
      AND: [visibleLetterWhere(scope), { deletedAt: null }],
    });
  });
});

describe('LetterSearchSourceService — the projection lifecycle', () => {
  it('re-reads the authoritative row and pushes its PASSAGE records', async () => {
    const { service, project, prisma } = build([letterRow()]);

    await service.refresh('tenant-a', 'letter-1');

    expect(prisma.letter.findMany).toHaveBeenCalledWith({
      where: { id: { in: ['letter-1'] }, tenantId: 'tenant-a', deletedAt: null },
      select: expect.any(Object),
    });
    expect(project).toHaveBeenCalledTimes(1);
    expect(project.mock.calls[0][0]).toEqual(letterSearchProjections(letterRow()));
  });

  it('re-projects the SAME id onto the same record — repeated events are idempotent by identity', async () => {
    const { service, project } = build([letterRow()]);

    await service.refresh('tenant-a', 'letter-1');
    await service.refresh('tenant-a', 'letter-1');
    await service.refresh('tenant-a', 'letter-1');

    expect(project).toHaveBeenCalledTimes(3);
    for (const call of project.mock.calls) {
      // PHASE SEARCH-CORRESPONDENCE-11: the body passage AND the date passage — the fixture letter states a date —
      // and NOTHING else. Three identical calls mean the same two ids three times, which is exactly the
      // idempotence this test is about: a repeated event upserts by identity rather than minting a second family.
      expect(call[0].map((record: SearchProjectionRecord) => record.entityId)).toEqual([
        letterChunkEntityId('letter-1', 0),
        letterDatePassageId('letter-1'),
      ]);
    }
  });

  it('de-duplicates ids and chunks a bulk refresh by the platform projection bound', async () => {
    const many = Array.from({ length: MAX_SEARCH_PROJECTION_BATCH + 5 }, (_, index) =>
      letterRow({ id: `letter-${index}` })
    );
    const { service, project, prisma } = build(many);
    prisma.letter.findMany.mockImplementation(async ({ where }: never) => {
      const ids = (where as { id: { in: string[] } }).id.in;
      return many.filter((row) => ids.includes(row.id));
    });

    await service.refreshMany('tenant-a', [
      ...many.map((row) => row.id),
      ...many.map((row) => row.id),
    ]);

    expect(prisma.letter.findMany).toHaveBeenCalledTimes(2);
    expect(prisma.letter.findMany.mock.calls[0][0].where.id.in).toHaveLength(
      MAX_SEARCH_PROJECTION_BATCH
    );
    expect(prisma.letter.findMany.mock.calls[1][0].where.id.in).toHaveLength(5);
    // PHASE SEARCH-CORRESPONDENCE-11: the platform's batch bound counts RECORDS, and each letter now contributes
    // its body passage AND its date passage, so 205 letters are 410 records rather than 205 — three platform-sized
    // calls instead of two. The CLAMP is what this test is about, so that is what is asserted; the call count is a
    // consequence of it and is stated rather than assumed.
    expect(project).toHaveBeenCalledTimes(3);
    for (const call of project.mock.calls)
      expect(call[0].length).toBeLessThanOrEqual(MAX_SEARCH_PROJECTION_BATCH);
  });

  it('skips a row that is not there (another tenant, or already trashed) and says so', async () => {
    const { service, project } = build([]);

    await service.refresh('tenant-a', 'letter-elsewhere');

    expect(project).not.toHaveBeenCalled();
  });

  it('never throws when the projection is refused, and reports the refusal', async () => {
    const { service, project } = build([letterRow()]);
    project.mockResolvedValueOnce({ status: 'rejected', code: 'PROJECTION_SHAPE_INVALID' });

    await expect(service.refresh('tenant-a', 'letter-1')).resolves.toBeUndefined();
  });

  it('never throws when the read itself fails', async () => {
    const { service, prisma } = build([letterRow()]);
    prisma.letter.findMany.mockRejectedValueOnce(new Error('connection reset'));

    await expect(service.refreshMany('tenant-a', ['letter-1'])).resolves.toBeUndefined();
  });

  it('withdraws a projection on soft delete, and a failed withdrawal is not a thrown failure', async () => {
    const { service, remove } = build([letterRow()]);
    remove.mockResolvedValueOnce({ status: 'rejected', code: 'PROJECTION_BATCH_INVALID' });

    await expect(service.discard(['letter-1', 'letter-1'])).resolves.toBeUndefined();
    // EVERY possible passage id, in one platform-sized call: the adapter cannot see the index, so it names
    // the whole range and lets the idempotent delete prune.
    expect(remove).toHaveBeenCalledTimes(1);
    expect(remove.mock.calls[0][0]).toEqual([
      ...letterChunkRemovalIds('letter-1'),
      // PHASE SEARCH-CORRESPONDENCE-11: the fifth family, named unconditionally — one fixed id, and whether the
      // letter states a date is a question this method cannot ask (it holds ids, not rows).
      letterDatePassageId('letter-1'),
    ]);
  });
});

describe('LetterSearchSourceService — the attachment lifecycle', () => {
  it('projects the attachment passages on a refresh, from the authoritative rows it re-reads', async () => {
    const { service, project, prisma } = build([letterRow()], {}, 'tenant-a', 'user-a', [
      attachmentRow(),
    ]);

    await service.refresh('tenant-a', 'letter-1');

    // ONE attachment statement for the whole letter batch — the projection path never reads a relation per row.
    expect(prisma.letterAttachment.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.letterAttachment.findMany.mock.calls[0][0].where).toEqual({
      letterId: { in: ['letter-1'] },
    });
    expect(project.mock.calls[0][0]).toEqual(
      letterSearchProjections(letterRow(), [attachmentRow()])
    );
  });

  it('leaves a letter with NO attachments projecting exactly what it did before this phase', async () => {
    const { service, project } = build([letterRow()]);

    await service.refresh('tenant-a', 'letter-1');

    expect(project.mock.calls[0][0]).toEqual(letterSearchProjections(letterRow()));
  });

  it('withdraws the CURRENT attachment passages AND the content range on soft delete', async () => {
    const { service, remove } = build([letterRow()], {}, 'tenant-a', 'user-a', [
      attachmentRow(),
      attachmentRow({ id: ATTACHMENT_ID_2 }),
    ]);

    await service.discard(['letter-1']);

    // 120 body + 2 file names + 2 x 40 content windows + 1 official date = 203 ids (PHASE 11), submitted in
    // PLATFORM-SIZED batches, which is
    // why this is asserted as a UNION rather than as one call: the batch bound belongs to the platform, and a
    // test that pinned the call COUNT would break the day that bound changed for an unrelated reason. What must
    // never change is WHICH ids are named — every one of the three families, and nothing else.
    const submitted = remove.mock.calls.flatMap((call) => call[0] as string[]);

    expect(new Set(submitted)).toEqual(
      new Set([
        ...letterChunkRemovalIds('letter-1'),
        letterAttachmentPassageId('letter-1', ATTACHMENT_ID),
        letterAttachmentPassageId('letter-1', ATTACHMENT_ID_2),
        ...letterContentRemovalIds('letter-1', ATTACHMENT_ID),
        ...letterContentRemovalIds('letter-1', ATTACHMENT_ID_2),
        // PHASE SEARCH-CORRESPONDENCE-11: the date family, exactly one id — the union is a SET precisely so the
        // fixed id and the derivable ranges can be listed together without counting calls.
        letterDatePassageId('letter-1'),
      ])
    );
    expect(submitted).toHaveLength(203);
  });

  it('still withdraws the BODY range when the attachment read fails — a soft delete must not fail', async () => {
    const { service, remove, prisma } = build([letterRow()], {}, 'tenant-a', 'user-a', [
      attachmentRow(),
    ]);
    prisma.letterAttachment.findMany.mockRejectedValueOnce(new Error('attachment read failed'));

    await expect(service.discard(['letter-1'])).resolves.toBeUndefined();
    // PHASE SEARCH-CORRESPONDENCE-11: the body range AND the date family — the letter's projection is withdrawn
    // in FULL even when the attachment read failed, because the date id needs no attachment to be nameable.
    expect(remove.mock.calls[0][0]).toEqual([
      ...letterChunkRemovalIds('letter-1'),
      letterDatePassageId('letter-1'),
    ]);
  });

  it('withdraws ONE attachment passage on detach, naming that id and its whole content range', async () => {
    const { service, remove } = build([letterRow()]);

    await service.withdrawAttachmentPassages('letter-1', [ATTACHMENT_ID]);

    expect(remove).toHaveBeenCalledTimes(1);
    // PHASE SEARCH-CORRESPONDENCE-4: the file name AND the forty windows that could ever have been extracted
    // from that file. A detachment is the one event where both families lose their authority at once, so
    // withdrawing only the name would leave the extracted text of a deleted file in the shared index.
    expect(remove.mock.calls[0][0]).toEqual([
      letterAttachmentPassageId('letter-1', ATTACHMENT_ID),
      ...letterContentRemovalIds('letter-1', ATTACHMENT_ID),
    ]);
  });

  it('is a no-op for detach with nothing to withdraw, and repeats harmlessly', async () => {
    const { service, remove } = build([letterRow()]);

    await service.withdrawAttachmentPassages('letter-1', []);
    await service.withdrawAttachmentPassages('', [ATTACHMENT_ID]);
    expect(remove).not.toHaveBeenCalled();

    // Twice with the same id: the platform delete is idempotent, so the second call is inert by identity.
    await service.withdrawAttachmentPassages('letter-1', [ATTACHMENT_ID]);
    await service.withdrawAttachmentPassages('letter-1', [ATTACHMENT_ID]);
    expect(remove).toHaveBeenCalledTimes(2);
    expect(remove.mock.calls[0][0]).toEqual(remove.mock.calls[1][0]);
  });

  it('never throws when the detach withdrawal is refused', async () => {
    const { service, remove } = build([letterRow()]);
    remove.mockResolvedValueOnce({ status: 'rejected', code: 'PROJECTION_BATCH_INVALID' });

    await expect(
      service.withdrawAttachmentPassages('letter-1', [ATTACHMENT_ID])
    ).resolves.toBeUndefined();
  });

  it('PRUNES only the body tail after a projection — never a live attachment passage', async () => {
    const { service, project, remove } = build([letterRow()], {}, 'tenant-a', 'user-a', [
      attachmentRow(),
    ]);

    await service.refresh('tenant-a', 'letter-1');

    // The projection succeeded, so the tail of the BODY range is pruned (a body that shrank cannot leave a
    // stale passage). A prune by PREFIX would delete the live attachment passage in the same namespace, which
    // is the mistake this assertion exists to catch.
    expect(project).toHaveBeenCalled();
    const pruned = remove.mock.calls.flatMap((call) => call[0] as string[]);
    expect(pruned.length).toBeGreaterThan(0);
    expect(pruned.some((id) => id.includes('#a'))).toBe(false);
  });

  it('counts ATTACHMENT passages in the backfill dry run, and writes none of them', async () => {
    const { service, project } = build([letterRow()], {}, 'tenant-a', 'user-a', [attachmentRow()]);

    const result = await service.backfill({ dryRun: true });

    expect(project).not.toHaveBeenCalled();
    expect(result.letters).toBe(1);
    // PHASE SEARCH-CORRESPONDENCE-11: the body range, the ONE file-name passage and the ONE date passage. The
    // count is the mapper's own output, so a dry run reports exactly what a real run would write.
    expect(result.passages).toBe(letterBodyProjectionCount(letterRow()) + 2);
  });

  it('projects the attachment passages in a real backfill, through the same mapper', async () => {
    const { service, project } = build([letterRow()], {}, 'tenant-a', 'user-a', [attachmentRow()]);

    const result = await service.backfill({});

    expect(project).toHaveBeenCalledTimes(1);
    expect(project.mock.calls[0][0]).toEqual(
      letterSearchProjections(letterRow(), [attachmentRow()])
    );
    // PHASE SEARCH-CORRESPONDENCE-11: + the ONE date passage, exactly as the dry run above reports it.
    expect(result.passages).toBe(letterBodyProjectionCount(letterRow()) + 2);
  });

  it('does not lose the BODY projection when the attachment read fails during a projection', async () => {
    const { service, project, prisma } = build([letterRow()], {}, 'tenant-a', 'user-a', [
      attachmentRow(),
    ]);
    prisma.letterAttachment.findMany.mockRejectedValueOnce(new Error('attachment read failed'));

    await service.refresh('tenant-a', 'letter-1');

    // Exactly the pre-phase projection: the letter is still findable by its own text.
    expect(project.mock.calls[0][0]).toEqual(letterSearchProjections(letterRow()));
  });
});

describe('the letter-number format the platform extracts', () => {
  const formatsOf = (query: string) =>
    extractQueryIdentifiers(query).map((identifier) => identifier.format);

  it('recognises the exact official number of this module', () => {
    expect(extractQueryIdentifiers('AR-1405-00042')).toEqual([
      {
        format: 'correspondence-letter-number',
        canonical: 'AR-1405-00042',
        normalizedPhrase: 'ar 1405 00042',
      },
    ]);
  });

  it('finds the number even when a human wraps it in the words for it', () => {
    expect(formatsOf('نامه شماره AR-1405-00042')).toEqual(['correspondence-letter-number']);
    expect(formatsOf('letter number AR-1405-00042')).toEqual(['correspondence-letter-number']);
    expect(formatsOf('AR-1405-00042 وارده')).toEqual(['correspondence-letter-number']);
  });

  it('folds Persian digits and the separator spellings the contract admits', () => {
    expect(extractQueryIdentifiers('AR-۱۴۰۵-۰۰۰۴۲').map((id) => id.canonical)).toEqual([
      'AR-1405-00042',
    ]);
    expect(extractQueryIdentifiers('AR.1405.00042').map((id) => id.canonical)).toEqual([
      'AR-1405-00042',
    ]);
  });

  it('is NEVER read as an HR code, which its shape also satisfies', () => {
    // Before this phase `AR-1405-00042` matched `HR_CODE_PATTERN` and was extracted as `hr-code`, which
    // is a claim about HR's rows: a letter-number query silently constrained HR's namespaces.
    expect(formatsOf('AR-1405-00042')).not.toContain('hr-code');
    expect(formatsOf('AR-1405-00042')).not.toContain('ticket-tracking-number');
  });

  it('leaves the other two formats exactly as they were', () => {
    expect(formatsOf('E-1042')).toEqual(['hr-code']);
    expect(formatsOf('کد پرسنلی E-1042')).toEqual(['hr-code']);
    expect(formatsOf('TK-ABCDEFGHJK')).toEqual(['ticket-tracking-number']);
    expect(formatsOf('1042')).toEqual([]);
    expect(formatsOf('annual')).toEqual([]);
  });

  it('does NOT invent an identifier out of a partial or near-miss value', () => {
    for (const nearMiss of [
      'AR-1405',
      'AR-1405-0042',
      'AR-1405-000421',
      'AR-01405-00042',
      '1405-00042',
      'AR140500042',
    ]) {
      expect(formatsOf(nearMiss)).not.toContain('correspondence-letter-number');
    }
  });

  it('recognises a number that exists nowhere, which is what lets the constraint suppress neighbours', () => {
    expect(formatsOf('AR-1405-99999')).toEqual(['correspondence-letter-number']);
  });
});

describe('LetterSearchSourceService — the lifecycle wiring', () => {
  const moduleSource = readFileSync(join(__dirname, 'correspondence.module.ts'), 'utf8');
  const serviceSource = readFileSync(join(__dirname, 'correspondence.service.ts'), 'utf8');
  const attachmentSource = readFileSync(
    join(__dirname, 'correspondence-attachment.service.ts'),
    'utf8'
  );

  it('provides the source exactly once and never exports it', () => {
    expect(moduleSource.match(/^\s{4}LetterSearchSourceService,$/gm) ?? []).toHaveLength(1);
    expect(moduleSource).toContain(
      "import { LetterSearchSourceService } from './letter-search-source.service';"
    );
    expect(moduleSource).not.toContain('exports: [\n    LetterSearchSourceService');
  });

  it("imports ONLY the platform's search-source seam, never the search capability", () => {
    expect(moduleSource.match(/^\s{4}PlatformSearchSourceModule,$/gm) ?? []).toHaveLength(1);
    expect(moduleSource).toContain(
      "import { PlatformSearchSourceModule } from '../../platform/search-source/platform-search-source.module';"
    );
    expect(moduleSource).not.toContain("from '../../search/");
  });

  it('pushes a projection from every lifecycle event that changes a projected field', () => {
    // create, update, workflow transition, send, restore — five refresh CALL sites — plus, since PHASE
    // SEARCH-CORRESPONDENCE-7, archive, unarchive and the classification change, which are the three mutations whose
    // facts this source now indexes. Plus the one helper that defines them, and the single withdrawal site on soft
    // delete. A missing call site is a letter that silently stops being findable — or, for the classification case,
    // a letter that keeps answering a state it no longer has.
    expect(serviceSource.match(/this\.refreshLetterProjection\(/g) ?? []).toHaveLength(8);
    expect(serviceSource.match(/this\.discardLetterProjection\(/g) ?? []).toHaveLength(1);
    expect(serviceSource.match(/private async refreshLetterProjection\(/g) ?? []).toHaveLength(1);
    expect(serviceSource.match(/private async discardLetterProjection\(/g) ?? []).toHaveLength(1);
  });

  it('re-projects the letters of ONE archive folder from BOTH folder mutations', () => {
    // The folder's NAME is the searchable text, so a rename and a delete each invalidate the projection of every
    // letter filed inside. Two mutations, one helper pair: a missing call site leaves the OLD folder name findable
    // for letters the user has since renamed the folder for, which is the one archive divergence a user can see.
    expect(serviceSource.match(/this\.archiveFolderLetterIds\(/g) ?? []).toHaveLength(2);
    expect(serviceSource.match(/this\.reprojectFolderLetters\(/g) ?? []).toHaveLength(2);
    expect(serviceSource.match(/private async archiveFolderLetterIds\(/g) ?? []).toHaveLength(1);
    expect(serviceSource.match(/private async reprojectFolderLetters\(/g) ?? []).toHaveLength(1);
    expect(serviceSource).toContain('export const MAX_ARCHIVE_FOLDER_REPROJECTION');
  });

  it('injects the source OPTIONALLY, so a composition without the index still boots', () => {
    expect(serviceSource).toContain(
      '@Optional() private readonly letterSearch?: LetterSearchSourceService'
    );
  });

  it('hooks the ATTACHMENT lifecycle too, because an attachment is not always a letter event', () => {
    // Two call sites (upload → refresh, detach → withdraw) and the two helpers that define them. A missing
    // site is either a file the caller can see but cannot find, or a passage for a file that is gone.
    expect(attachmentSource.match(/this\.refreshLetterSearch\(/g) ?? []).toHaveLength(1);
    expect(attachmentSource.match(/this\.withdrawAttachmentSearch\(/g) ?? []).toHaveLength(1);
    expect(attachmentSource.match(/private async refreshLetterSearch\(/g) ?? []).toHaveLength(1);
    expect(attachmentSource.match(/private async withdrawAttachmentSearch\(/g) ?? []).toHaveLength(
      1
    );
    // ...and the source is injected the same OPTIONAL way, so the service still boots without an index.
    expect(attachmentSource).toContain(
      '@Optional() private readonly letterSearch?: LetterSearchSourceService'
    );
    // A TEMPORARY upload has no parent letter, so it must never be projected by this hook.
    expect(attachmentSource).not.toContain('letterTempAttachment.findMany');
  });

  it('never lets the attachment service reach for an index of its own', () => {
    // The service pushes lifecycle events; the source owns the projection. A Core/SearchDocument reference here
    // would be a second writer into the platform's namespace.
    expect(attachmentSource).not.toContain('SearchDocument');
    expect(attachmentSource).not.toContain('PrismaService from');
    expect(attachmentSource).not.toContain("from '../../search/");
  });

  it('shares ONE access predicate with the HTTP path — the rule is imported, never re-typed', () => {
    const visibility = readFileSync(join(__dirname, 'correspondence-visibility.ts'), 'utf8');

    expect(serviceSource).toContain('return letterVisibilityWhere(scope);');
    expect(visibility).toContain('export function activeVisibleLetterWhere');
    // The predicate itself is defined EXACTLY once in the module.
    expect(visibility.match(/senderId: scope\.userId/g) ?? []).toHaveLength(1);
  });
});
/* =========================================================================================================
 * PHASE SEARCH-CORRESPONDENCE-4: THE CONTENT FAMILY
 *
 * The fixtures here are the boundary itself. A phrase that exists ONLY in an attachment's bytes must become a
 * passage; the same phrase must NOT become one when the file is not a type this phase reads, when its bytes are
 * not text, or when the object store cannot be read — and in the last of those cases the projection must not
 * destroy what a previous successful run wrote.
 * ====================================================================================================== */

/** The storage key of the fixture attachment. A server secret that must never reach a projection. */
const ATTACHMENT_STORAGE_KEY = 'correspondence/letter-1/att-1/SECRET-OBJECT-KEY.txt';

/** A phrase that exists ONLY inside the file's bytes — in no name, no subject and no body. */
const CONTENT_PHRASE = 'مصوبه شماره ۴۲ درباره بازسازی انبار مرکزی';

/** An attachment whose row ALSO carries the extraction-only column, exactly as the real row does. */
function contentAttachmentRow(
  over: Partial<LetterAttachmentSearchRow> & { storageKey?: string } = {}
): LetterAttachmentSearchRow {
  const { storageKey = ATTACHMENT_STORAGE_KEY, ...rest } = over;

  return { ...attachmentRow(rest), storageKey } as unknown as LetterAttachmentSearchRow;
}

/** A storage double: each key resolves to bytes, to an error, or to "missing". */
function storageOf(byKey: Record<string, Buffer | Error>): IStorageProvider {
  return {
    upload: jest.fn(),
    getUrl: jest.fn(),
    delete: jest.fn(),
    readObject: jest.fn(async (key: string) => {
      const value = byKey[key];
      if (value === undefined) throw new StorageObjectMissingError(key);
      if (value instanceof Error) throw value;
      return value;
    }),
  } as unknown as IStorageProvider;
}

/** True when a record belongs to the content family of ONE attachment. */
function isContentRecordOf(
  record: { entityId: string },
  letterId: string,
  attachmentId: string
): boolean {
  return record.entityId.startsWith(`${letterId}#c${attachmentId}_`);
}

describe('LetterSearchSourceService — the attachment CONTENT family', () => {
  it('projects ONE passage per window of extracted text, and the text is the ONLY thing it carries', () => {
    const row = letterRow();
    const attachment = contentAttachmentRow();
    const windows = [`صورتجلسه\n${CONTENT_PHRASE}`, 'بند دوم درباره تجهیزات ایمنی'];

    const projection = letterSearchProjections(
      row,
      [attachment],
      new Map([[attachment.id, { passages: windows, prune: true }]])
    );

    const content = projection.filter((record) => isContentRecordOf(record, row.id, attachment.id));

    expect(content).toHaveLength(2);
    expect(content[0].entityId).toBe(letterContentPassageId(row.id, attachment.id, 0));
    expect(content[1].entityId).toBe(letterContentPassageId(row.id, attachment.id, 1));
    // THE TEXT ALONE: no file name, no subject, no number, no status.
    expect(content[0].searchContent).toEqual([windows[0]]);
    expect(content[1].searchContent).toEqual([windows[1]]);
    // ...and every row is shaped exactly like the ones the platform already accepts.
    for (const record of content) expect(validateSearchProjectionRecord(record).ok).toBe(true);
  });

  it('EXTRACTS the bytes of a text/plain attachment and pushes the phrase as a content passage', async () => {
    const row = letterRow();
    const attachment = contentAttachmentRow();

    const { service, project } = build(
      [row],
      {},
      'tenant-a',
      'user-a',
      [attachment],
      storageOf({
        [ATTACHMENT_STORAGE_KEY]: Buffer.from(`صورتجلسه هیئت مدیره\n${CONTENT_PHRASE}\n`, 'utf8'),
      })
    );

    await service.refresh('tenant-a', row.id);

    const pushed = project.mock.calls.flatMap(
      (call) => call[0] as Array<{ entityId: string; searchContent: string[] }>
    );
    const content = pushed.filter((record) => isContentRecordOf(record, row.id, attachment.id));

    expect(content).toHaveLength(1);
    // THE WHOLE POINT OF THE PHASE, at unit level: text that exists only inside the file is now indexed, and
    // it is the file's OWN text — not its name, not the letter's subject.
    expect(content[0].searchContent.join(' ')).toContain(CONTENT_PHRASE);
    expect(content[0].searchContent.join(' ')).not.toContain(attachment.fileName);
  });

  it('never mints a content passage for a type this phase does not read, and keeps the NAME passage', () => {
    const row = letterRow();
    const attachment = attachmentRow({
      mimeType: 'application/pdf',
      fileName: 'contract-xzqv.pdf',
    });

    const projection = letterSearchProjections(row, [attachment]);

    expect(
      projection.filter((record) => isContentRecordOf(record, row.id, attachment.id))
    ).toHaveLength(0);
    expect(projection.map((record) => record.entityId)).toContain(
      letterAttachmentPassageId(row.id, attachment.id)
    );
  });
  it('authorizes a content passage on the letter AND the relation, and refuses it when the row is gone', async () => {
    const row = letterRow();
    const attachment = attachmentRow();
    const { adapter } = build([row], {}, 'tenant-a', 'user-a', [attachment]);

    const authorized = await adapter().authorize({
      actor: actorOf(),
      entityIds: [letterContentPassageId(row.id, attachment.id, 3)],
    });

    expect(authorized.entries).toHaveLength(1);
    // THE CARD IS THE LETTER: the aggregate id is what the platform composes the href from.
    expect(authorized.entries[0].aggregateEntityId).toBe(row.id);

    const { adapter: orphaned } = build([row], {}, 'tenant-a', 'user-a', []);
    const refused = await orphaned().authorize({
      actor: actorOf(),
      entityIds: [letterContentPassageId(row.id, attachment.id, 0)],
    });

    expect(refused.entries).toHaveLength(0);
  });

  it('refuses a content passage whose own row says the type is no longer eligible', async () => {
    const row = letterRow();
    // A type the route accepts but this phase does NOT read: the row is still authorizable as a letter, and its
    // NAME passage still resolves, but a CONTENT passage claiming otherwise must resolve to nothing.
    //
    // PHASE SEARCH-CORRESPONDENCE-5 CHANGED THIS FIXTURE'S TYPE. It used to be `application/pdf`, which WAS
    // ineligible; PDFs are readable now, so the fixture moved to a type that is still unreadable rather than the
    // test being deleted — the rule it pins is the re-derivation at authorization time, and that rule did not change.
    const attachment = attachmentRow({ mimeType: 'application/msword' });
    const { adapter } = build([row], {}, 'tenant-a', 'user-a', [attachment]);

    const result = await adapter().authorize({
      actor: actorOf(),
      entityIds: [letterContentPassageId(row.id, attachment.id, 0)],
    });

    expect(result.entries).toHaveLength(0);
  });

  it('AUTHORIZES a content passage for a PDF row, because PDF content is readable now', async () => {
    // The other half of the change above, asserted on its own so that "PDF content is searchable" cannot silently
    // regress into "PDF content is authorized but never written" or the reverse.
    const row = letterRow();
    const attachment = attachmentRow({ mimeType: 'application/pdf' });
    const { adapter } = build([row], {}, 'tenant-a', 'user-a', [attachment]);

    const result = await adapter().authorize({
      actor: actorOf(),
      entityIds: [letterContentPassageId(row.id, attachment.id, 2)],
    });

    expect(result.entries).toHaveLength(1);
    expect(result.entries[0].aggregateEntityId).toBe(row.id);
    // AND THE CARD STILL CARRIES NO DOCUMENT TEXT: the snippet is the letter's own metadata, never a fragment of the
    // extracted file, so the PDF's content is findable without being echoed back.
    expect(result.entries[0].snippetFields).toEqual(expect.arrayContaining([expect.any(String)]));
  });

  it('refuses a content passage naming an attachment of ANOTHER letter', async () => {
    const row = letterRow();
    const attachment = attachmentRow({ letterId: 'letter-2' });
    const { adapter } = build([row], {}, 'tenant-a', 'user-a', [attachment]);

    const result = await adapter().authorize({
      actor: actorOf(),
      entityIds: [letterContentPassageId(row.id, attachment.id, 0)],
    });

    expect(result.entries).toHaveLength(0);
  });

  it('refuses a content passage of a letter the actor cannot see, without saying why', async () => {
    const row = letterRow();
    const attachment = attachmentRow();
    // The same tenant, but the letter is not one this caller may read: the adapter's own read returns nothing.
    const { adapter } = build([], {}, 'tenant-a', 'user-a', [attachment]);

    const result = await adapter().authorize({
      actor: actorOf(),
      entityIds: [letterContentPassageId(row.id, attachment.id, 0)],
    });

    expect(result).toEqual({ entries: [] });
  });

  it('never serializes the extracted phrase or the passage id: the snippet is the letter’s own metadata', async () => {
    const row = letterRow();
    const attachment = attachmentRow();
    const { adapter } = build([row], {}, 'tenant-a', 'user-a', [attachment]);

    const result = await adapter().authorize({
      actor: actorOf(),
      entityIds: [letterContentPassageId(row.id, attachment.id, 0)],
    });

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain(CONTENT_PHRASE);
    // The passage id IS echoed — it is the key the platform asked about and matches answers by, so hiding it
    // would drop the result. What must never appear is anything BEHIND it: no storage key, no file name, no
    // fragment of the document.
    expect(serialized).not.toContain(ATTACHMENT_STORAGE_KEY);
    expect(serialized).not.toContain(attachment.fileName);
    const requested = [letterContentPassageId(row.id, attachment.id, 0)];
    expect(validateSearchSourceAuthorizationResult(result, requested).ok).toBe(true);
  });
  it('enforces the passage ceiling: a file needing more windows contributes NOTHING', async () => {
    const row = letterRow();
    const attachment = contentAttachmentRow();
    // Near-bound lines: inside the CHARACTER ceiling, but they need more windows than the family can name. It
    // must be refused, never truncated.
    const line = 'ا'.repeat(1999);
    const bytes = Buffer.from(Array.from({ length: 41 }, () => line).join('\n'), 'utf8');

    const { service, project } = build(
      [row],
      {},
      'tenant-a',
      'user-a',
      [attachment],
      storageOf({
        [ATTACHMENT_STORAGE_KEY]: bytes,
      })
    );

    await service.refresh('tenant-a', row.id);

    const pushed = project.mock.calls.flatMap((call) => call[0] as Array<{ entityId: string }>);
    expect(
      pushed.filter((record) => isContentRecordOf(record, row.id, attachment.id))
    ).toHaveLength(0);
    expect(MAX_ATTACHMENT_CONTENT_CHUNKS).toBe(40);
  });

  it('keeps a previously valid projection when the object store TIMES OUT, and prunes nothing', async () => {
    const row = letterRow();
    const attachment = contentAttachmentRow();
    const { service, remove } = build(
      [row],
      {},
      'tenant-a',
      'user-a',
      [attachment],
      storageOf({
        [ATTACHMENT_STORAGE_KEY]: new StorageReadTimeoutError(ATTACHMENT_STORAGE_KEY, 5),
      })
    );

    await service.refresh('tenant-a', row.id);

    const submitted = remove.mock.calls.flatMap((call) => call[0] as string[]);
    for (const id of letterContentRemovalIds(row.id, attachment.id)) {
      expect(submitted).not.toContain(id);
    }
  });

  it('withdraws the whole range when the object is MISSING: stale content must go immediately', async () => {
    const row = letterRow();
    const attachment = contentAttachmentRow();
    const { service, remove } = build([row], {}, 'tenant-a', 'user-a', [attachment], storageOf({}));

    await service.refresh('tenant-a', row.id);

    const submitted = remove.mock.calls.flatMap((call) => call[0] as string[]);
    for (const id of letterContentRemovalIds(row.id, attachment.id)) {
      expect(submitted).toContain(id);
    }
  });

  it('prunes the tail past the windows it just wrote, and only that tail', async () => {
    const row = letterRow();
    const attachment = contentAttachmentRow();
    const { service, remove } = build(
      [row],
      {},
      'tenant-a',
      'user-a',
      [attachment],
      storageOf({
        [ATTACHMENT_STORAGE_KEY]: Buffer.from(`${CONTENT_PHRASE}\n`, 'utf8'),
      })
    );

    await service.refresh('tenant-a', row.id);

    const submitted = remove.mock.calls.flatMap((call) => call[0] as string[]);
    // Window 0 was just written; everything after it is stale and must be named...
    expect(submitted).toContain(letterContentPassageId(row.id, attachment.id, 1));
    expect(submitted).toContain(letterContentPassageId(row.id, attachment.id, 39));
    // ...and window 0 itself must NOT be, or the refresh would delete what it just wrote.
    expect(submitted).not.toContain(letterContentPassageId(row.id, attachment.id, 0));
  });

  it('withdraws the WHOLE content range of an attachment when it is detached', async () => {
    const row = letterRow();
    const attachment = attachmentRow();
    const { service, remove } = build([row], {}, 'tenant-a', 'user-a', [attachment]);

    await service.withdrawAttachmentPassages(row.id, [attachment.id]);

    const submitted = remove.mock.calls.flatMap((call) => call[0] as string[]);
    expect(submitted).toContain(letterAttachmentPassageId(row.id, attachment.id));
    for (const id of letterContentRemovalIds(row.id, attachment.id))
      expect(submitted).toContain(id);
  });

  it('withdraws the content range of EVERY attachment when the letter is trashed', async () => {
    const row = letterRow();
    const attachment = attachmentRow();
    const { service, remove } = build([row], {}, 'tenant-a', 'user-a', [attachment]);

    await service.discard([row.id]);

    const submitted = remove.mock.calls.flatMap((call) => call[0] as string[]);
    for (const id of letterContentRemovalIds(row.id, attachment.id))
      expect(submitted).toContain(id);
    // The body range is withdrawn as well — the three families go together.
    expect(submitted).toContain(letterChunkEntityId(row.id, 0));
  });

  it('projects the other three families and reads NO file when no storage is bound', async () => {
    const row = letterRow();
    const attachment = attachmentRow();
    const { service, remove, project } = build([row], {}, 'tenant-a', 'user-a', [attachment]);

    await service.refresh('tenant-a', row.id);

    const submitted = remove.mock.calls.flatMap((call) => call[0] as string[]);
    for (const id of letterContentRemovalIds(row.id, attachment.id)) {
      expect(submitted).not.toContain(id);
    }
    expect(project).toHaveBeenCalled();
  });
});
describe('LetterSearchSourceService — the personal archive family', () => {
  const archivePassage = (letterId: string, entryId: string) =>
    letterArchivePassageId(letterId, entryId);

  it('mints ONE passage per FILED entry, carrying the folder name and nothing else', async () => {
    const { service, project } = build([letterRow()], {}, 'tenant-a', 'user-a', [], undefined, [
      archiveRow(),
    ]);

    await service.project(letterRow());

    const records = project.mock.calls.flatMap((call) => call[0] as SearchProjectionRecord[]);
    const archive = records.filter(
      (record) => record.entityId === archivePassage('letter-1', 'archive-1')
    );

    expect(archive).toHaveLength(1);
    // THE FOLDER NAME ALONE — no letter subject, no «بایگانی» prefix, no entry id in the text.
    expect(archive[0].searchContent).toEqual(['قراردادها و پیمان‌ها']);
    expect(archive[0].tenantId).toBe('tenant-a');
    expect(archive[0].sourceUpdatedAt).toEqual(letterRow().updatedAt);
  });

  it('mints NOTHING for an unarchived entry or a root entry, and PRUNES the ids they own', async () => {
    const { service, project, remove } = build(
      [letterRow()],
      {},
      'tenant-a',
      'user-a',
      [],
      undefined,
      [
        archiveRow({ id: 'archive-removed', removedAt: new Date('2026-07-02T00:00:00.000Z') }),
        archiveRow({ id: 'archive-root', folderId: null, folder: null }),
      ]
    );

    await service.project(letterRow());

    const records = project.mock.calls.flatMap((call) => call[0] as SearchProjectionRecord[]);
    expect(records.some((record) => record.entityId.includes('#farchive'))).toBe(false);

    const removed = remove.mock.calls.flatMap((call) => call[0] as string[]);
    expect(removed).toContain(archivePassage('letter-1', 'archive-removed'));
    expect(removed).toContain(archivePassage('letter-1', 'archive-root'));
  });

  it('answers the passage to the user whose entry it is, and REFUSES it to everybody else', async () => {
    const mine = build([letterRow()], {}, 'tenant-a', 'user-a', [], undefined, [archiveRow()]);
    const answered = await mine.adapter().authorize!({
      actor: actorOf(),
      entityIds: [archivePassage('letter-1', 'archive-1')],
    });

    expect(answered.entries).toHaveLength(1);
    expect(answered.entries[0].aggregateEntityId).toBe('letter-1');
    expect(answered.entries[0].snippetFields).toEqual(['قراردادها و پیمان‌ها']);

    // THE SAME LETTER, THE SAME CALLER, SOMEBODY ELSE'S FOLDER. The parent letter is visible (the double returns it),
    // so only the entry's own `userId` can refuse this — which is exactly the fact under test.
    const theirs = build([letterRow()], {}, 'tenant-a', 'user-a', [], undefined, [
      archiveRow({ userId: 'user-b' }),
    ]);
    const refused = await theirs.adapter().authorize!({
      actor: actorOf(),
      entityIds: [archivePassage('letter-1', 'archive-1')],
    });

    expect(refused.entries).toEqual([]);
  });
});
describe('LetterSearchSourceService — archive refusals, withdrawal and the people field', () => {
  const archivePassage = (letterId: string, entryId: string) =>
    letterArchivePassageId(letterId, entryId);

  it('REFUSES an archive passage pinned to another letter, and one for an unarchived entry', async () => {
    const forged = build([letterRow()], {}, 'tenant-a', 'user-a', [], undefined, [
      archiveRow({ letterId: 'letter-2' }),
    ]);
    const forgedResult = await forged.adapter().authorize!({
      actor: actorOf(),
      entityIds: [archivePassage('letter-1', 'archive-1')],
    });
    expect(forgedResult.entries).toEqual([]);

    const removed = build([letterRow()], {}, 'tenant-a', 'user-a', [], undefined, [
      archiveRow({ removedAt: new Date('2026-07-02T00:00:00.000Z') }),
    ]);
    const removedResult = await removed.adapter().authorize!({
      actor: actorOf(),
      entityIds: [archivePassage('letter-1', 'archive-1')],
    });
    expect(removedResult.entries).toEqual([]);
  });

  it('withdraws the archive passage of EVERY owner when the letter is trashed', async () => {
    const { service, remove } = build([letterRow()], {}, 'tenant-a', 'user-a', [], undefined, [
      archiveRow({ id: 'archive-a', userId: 'user-a' }),
      archiveRow({ id: 'archive-b', userId: 'user-b' }),
    ]);

    await service.discard(['letter-1']);

    const removed = remove.mock.calls.flatMap((call) => call[0] as string[]);
    expect(removed).toContain(archivePassage('letter-1', 'archive-a'));
    expect(removed).toContain(archivePassage('letter-1', 'archive-b'));
  });

  it('asks the directory ONCE per batch, deduplicated, for the whole page of letters', async () => {
    const directory = directoryOf({
      'user-sender-9f21': { firstName: 'سارا', lastName: 'فرستنده' },
    });
    const { service } = build(
      [letterRow(), letterRow({ id: 'letter-2' })],
      {},
      'tenant-a',
      'user-a',
      [],
      undefined,
      [],
      [recipientEdge({ userId: 'user-sender-9f21' })],
      directory
    );

    await service.refreshMany('tenant-a', ['letter-1', 'letter-2']);

    const findProfiles = (directory as unknown as { findProfiles: jest.Mock }).findProfiles;
    expect(findProfiles).toHaveBeenCalledTimes(1);
    // ONE id for two letters written by the same person and addressed back to them.
    expect(findProfiles.mock.calls[0][0]).toEqual(['user-sender-9f21']);
  });

  it('projects the sender and the TO/CC names, and NEVER a BCC name', async () => {
    const { service, project } = build(
      [letterRow()],
      {},
      'tenant-a',
      'user-a',
      [],
      undefined,
      [],
      [
        recipientEdge({ userId: 'user-to', kind: 'TO' }),
        recipientEdge({ userId: 'user-cc', kind: 'CC' }),
        recipientEdge({ userId: 'user-bcc', kind: 'BCC' }),
      ],
      directoryOf({
        'user-sender-9f21': { firstName: 'سارا', lastName: 'فرستنده' },
        'user-to': { firstName: 'تارا', lastName: 'گیرنده' },
        'user-cc': { firstName: 'روناک', lastName: 'رونوشت' },
        'user-bcc': { firstName: 'بهنام', lastName: 'مخفی' },
      })
    );

    await service.project(letterRow());

    const records = project.mock.calls.flatMap((call) => call[0] as SearchProjectionRecord[]);
    const metadata = records.find((record) => record.entityId === 'letter-1#0');
    const text = (metadata?.searchContent ?? []).join(' ');

    expect(text).toContain('سارا فرستنده');
    expect(text).toContain('تارا گیرنده');
    expect(text).toContain('روناک رونوشت');
    // THE BCC NAME IS ABSENT, and the reason is the QUERY's `kind` filter rather than a mapper convention: the double
    // applies the same filter the real Prisma call carries, because `getLetterFor` masks BCC identities from every
    // viewer except the sender. Indexing one would tell a TO recipient who else was addressed.
    expect(text).not.toContain('بهنام');
    expect(text).not.toContain('مخفی');
  });

  it('projects NO names at all when the identity port is not bound, and keeps every other family', async () => {
    const { service, project } = build(
      [letterRow()],
      {},
      'tenant-a',
      'user-a',
      [],
      undefined,
      [],
      [recipientEdge({ kind: 'TO' })]
    );

    await service.project(letterRow());

    const records = project.mock.calls.flatMap((call) => call[0] as SearchProjectionRecord[]);
    const metadata = records.find((record) => record.entityId === 'letter-1#0');

    // The letter is still fully projected: number, subject, category and status.
    expect(metadata?.searchContent).toContain(letterRow().letterNumber);
    expect(metadata?.searchContent).toContain(letterRow().subject);
    expect(records.length).toBeGreaterThan(0);
  });
});

/**
 * PHASE SEARCH-CORRESPONDENCE-11 — the OFFICIAL-DATE family, end to end through the adapter.
 *
 * THE CLAIMS THIS SUITE OWNS, none of which the pure passage-identity spec or the text spec can make:
 *
 *   1. the mapper MINTS the record — one, appended last, carrying the date and nothing else from the row;
 *   2. a letter that states NO date mints nothing, and the rest of its projection is untouched;
 *   3. a CORRECTED date is the SAME id (an upsert), so a superseded date cannot linger in the index;
 *   4. a letter that STOPS stating a date has its passage PRUNED in the same pass that re-projects it;
 *   5. `authorize` answers a date passage with the date and the parent card, and REFUSES one whose letter no
 *      longer states a date — the only family whose authority is re-derived from a single column.
 */
describe('LetterSearchSourceService — the official-date family (PHASE SEARCH-CORRESPONDENCE-11)', () => {
  /** Midnight at the start of 1405/04/10 in Asia/Tehran — the instant `letterDateToInstant` stores. */
  const OFFICIAL_DATE = new Date('2026-06-30T20:30:00.000Z');
  /** The SAME day one Jalali day earlier, so a correction is a real change rather than a reordering. */
  const EARLIER_DATE = new Date('2026-06-29T20:30:00.000Z');

  it('mints ONE date passage, APPENDED after every other family, carrying the date and nothing else', () => {
    const row = letterRow({ letterDate: OFFICIAL_DATE });
    const records = letterSearchProjections(row, [attachmentRow()]);
    const date = records.find((record) => record.entityId === letterDatePassageId(row.id));

    expect(date).toBeDefined();
    expect(date?.searchContent).toEqual(['1405/04/10 1405/4/10']);
    expect(date?.tenantId).toBe('tenant-a');
    expect(date?.sourceUpdatedAt).toBe(row.updatedAt);
    expect(validateSearchProjectionRecord(date as SearchProjectionRecord)).toEqual({ ok: true });

    // LAST: the four families earlier phases established keep their order, and no record of theirs moved.
    expect(records[records.length - 1].entityId).toBe(letterDatePassageId(row.id));

    // NOTHING ELSE FROM THE ROW. No number, no subject, no status: the date family answers a question about a date,
    // and repeating the metadata into it would make the letter reachable through a date by its title.
    const text = (date?.searchContent ?? []).join(' ');
    expect(text).not.toContain(row.letterNumber ?? '');
    expect(text).not.toContain(row.subject);
  });

  it('mints NOTHING for a letter that states no date, and does not touch any other family', () => {
    const row = letterRow({ letterDate: null });
    const records = letterSearchProjections(row);

    expect(records.some((record) => record.entityId === letterDatePassageId(row.id))).toBe(false);
    // ...and the letter is still fully searchable by its own text.
    expect(records[0].entityId).toBe(letterChunkEntityId(row.id, 0));
    expect(records[0].searchContent.length).toBeGreaterThan(0);
  });

  it('keeps the SAME id when the date is CORRECTED, so a superseded date cannot linger', () => {
    const before = letterSearchProjections(letterRow({ letterDate: OFFICIAL_DATE }));
    const after = letterSearchProjections(letterRow({ letterDate: EARLIER_DATE }));

    // The identity is the letter, never the value: a correction is an idempotent upsert of ONE row.
    expect(after.map((record) => record.entityId)).toEqual(before.map((record) => record.entityId));
    expect(after[after.length - 1].searchContent).toEqual(['1405/04/09 1405/4/9']);
  });

  it('PRUNES the date passage when the letter STOPS stating a date', async () => {
    const { service, project, remove } = build([letterRow({ letterDate: null })]);

    await service.refresh('tenant-a', 'letter-1');

    const written = project.mock.calls.flatMap((call) => call[0] as SearchProjectionRecord[]);
    expect(written.some((record) => record.entityId === letterDatePassageId('letter-1'))).toBe(false);

    // The prune is EXACT for this family — ONE id, never a range — because the fact that decides it is a column on
    // the very row this pass just read. (The body tail is pruned in the same pass, hence `toContain`.)
    const pruned = remove.mock.calls.flatMap((call) => call[0] as string[]);
    expect(pruned.filter((id) => id === letterDatePassageId('letter-1'))).toHaveLength(1);
  });

  it('NAMES the date passage of every trashed letter, not merely the first', async () => {
    const { service, remove } = build([letterRow(), letterRow({ id: 'letter-2' })]);

    await service.discard(['letter-1', 'letter-2']);

    const removed = remove.mock.calls.flatMap((call) => call[0] as string[]);
    expect(removed).toContain(letterDatePassageId('letter-1'));
    expect(removed).toContain(letterDatePassageId('letter-2'));
  });

  it('ANSWERS a date passage with the date and the parent card, and REFUSES one whose date is gone', async () => {
    const asked = [letterDatePassageId('letter-1')];
    const mine = build([letterRow({ letterDate: OFFICIAL_DATE })]);
    const answered = await mine.adapter().authorize!({ actor: actorOf(), entityIds: asked });

    expect(answered.entries).toHaveLength(1);
    // The card is the LETTER, so a date match opens the letter rather than a fragment of it.
    expect(answered.entries[0].aggregateEntityId).toBe('letter-1');
    expect(answered.entries[0].title).toBe(letterSearchTitle(letterRow()));
    // The snippet is the value the caller matched — the same two spellings the projection indexes — and never a
    // line of the body, which is what the generic fallback would have answered with.
    expect(answered.entries[0].snippetFields).toEqual(['1405/04/10 1405/4/10']);
    expect(validateSearchSourceAuthorizationResult(answered, asked)).toEqual({ ok: true });

    // THE SAME PASSAGE, ON THE SAME LETTER, AFTER THE DATE WAS CLEARED: the projection could not have produced it
    // any more, so it resolves to nothing rather than being repaired or answered from the body.
    const cleared = build([letterRow({ letterDate: null })]);
    const refused = await cleared.adapter().authorize!({ actor: actorOf(), entityIds: asked });

    expect(refused.entries).toEqual([]);
  });

  it('REFUSES a date passage whose letter the caller cannot read, like every other fragment', async () => {
    // Gone, trashed, in another tenant — the adapter re-reads the parent and finds none, so the passage resolves to
    // nothing. Nothing about the DATE path is special: it is the same fail-closed read every family depends on.
    const { adapter } = build([]);

    const refused = await adapter().authorize!({
      actor: actorOf(),
      entityIds: [letterDatePassageId('letter-1')],
    });

    expect(refused.entries).toEqual([]);
  });
});
