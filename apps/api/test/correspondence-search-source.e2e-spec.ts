import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { randomUUID } from 'node:crypto';
// PHASE SEARCH-CORRESPONDENCE-12: the real backfill and reconciliation entry points are invoked as
// CHILD PROCESSES with the exact flags the operator documentation states, so `spawn` is the honest way
// to run them — an in-process call would prove the method, not the command.
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import {
  INestApplication,
  UnauthorizedException,
  ValidationPipe,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { Request } from 'express';
import request from 'supertest';
import { PrismaService as CorePrismaService } from '../src/database/prisma.service';
import { RoleName } from '../src/generated/core-client';
import { PrismaModule } from '../src/database/prisma.module';
import { SearchModule } from '../src/search/search.module';
import { EMBEDDING_DIMENSIONS } from '../src/search/search.constants';
import { JwtAuthGuard } from '../src/auth/guards/jwt-auth.guard';
import { RolesGuard } from '../src/auth/rbac/guards/roles.guard';
import { RbacModule } from '../src/auth/rbac/rbac.module';
import { Permissions } from '../src/auth/rbac/constants/permissions';
import { TenantContextInterceptor } from '../src/tenant/tenant-context.interceptor';
import { TenantModule } from '../src/tenant/tenant.module';
import { TrashModule } from '../src/trash/trash.module';
import { InboxSourceModule } from '../src/platform/home-inbox/inbox-source.module';
import { CorrespondenceModule } from '../src/modules/correspondence/correspondence.module';
import { CorrespondencePrismaService } from '../src/modules/correspondence/database/correspondence-prisma.service';
import type { IStorageProvider } from '../src/storage/i-storage.provider';
import {
  CORRESPONDENCE_LETTER_SEARCH_SOURCE_KEY,
  LetterSearchSourceService,
} from '../src/modules/correspondence/letter-search-source.service';
import {
  letterAttachmentPassageId,
  // PHASE SEARCH-CORRESPONDENCE-12: the official-date family, judged by the SAME id arithmetic the
  // adapter mints with, so an assertion about "the date passage of this letter" cannot drift from it.
  letterDatePassageId,
  parseLetterPassageId,
  MAX_ATTACHMENT_CONTENT_CHUNKS,
} from '../src/modules/correspondence/letter-search-passages';
import { SearchSourceService } from '../src/platform/search-source/search-source.service';
import type { SearchResponseDto, SearchResultDto } from '../src/search/search.types';
import { normalizeForQuery, ZWNJ } from '../src/search/persian-normalize';
import { buildImageOnlyPdf, buildTextPdf } from './pdf-fixtures';
import { DOCX_SENTINELS, buildCanonicalDocx } from './docx-fixtures';
import { XLSX_SENTINELS, buildCanonicalXlsx } from './xlsx-fixtures';

/**
 * PHASE SEARCH-CORRESPONDENCE-1: the Correspondence LETTER search source, end to end over REAL
 * PostgreSQL + pgvector, REAL `correspondence_db` rows and the REAL `GET /search` route.
 *
 * THE ACCEPTANCE CHAIN THIS SUITE ASSERTS, IN ORDER
 * ------------------------------------------------
 *   1. real tenants and real Core users exist;
 *   2. a real Letter is created, edited, given a recipient and SENT through the module's OWN HTTP
 *      routes — so the projection is produced by the production lifecycle hooks, never by the test;
 *   3. the projection lands in the real `core_db."SearchDocument"` row for
 *      (`EXTERNAL`, `correspondence.letter`, letterId), tenant-scoped, with a real 1536-dimension
 *      embedding;
 *   4. the real Global Search endpoint retrieves it lexically, semantically, in hybrid mode and by its
 *      exact official number;
 *   5. the real authorization edge decides whether the caller sees it at all — participants and the
 *      entitled manager yes, a same-tenant stranger and another tenancy no, even with the exact
 *      number;
 *   6. the projection carries NOTHING outside the allowlist: the letter body, the recipients, the
 *      sender id, the send key and the raw provider error appear in no result, no snippet, no field
 *      of the response JSON and no column of the index row.
 *
 * THE ONE DOUBLED SEAM IS THE EMBEDDING PROVIDER. `OPENAI_BASE_URL` points at a deterministic local
 * server producing a 1536-dimension unit vector, exactly as the existing `persian-record-quality`
 * and cross-source identity suites do. Everything else is production code: the module's own routes,
 * its own service, its own adapter, the platform's own registry, projection writer, retrieval SQL,
 * ranking, authorization, composition and response envelope. The results therefore prove
 * REPRODUCIBLE RETRIEVAL THROUGH THE PRODUCTION PATH — and they are NOT evidence about the semantic
 * quality of a commercial Persian embedding model.
 *
 * SAFETY: the harness's global setup attests the disposable cluster before any write, and this suite
 * writes only synthetic tenants, users, letters and projections that it creates itself.
 */
// A PORT OF THIS SUITE OWN, chosen because nothing else on this machine listens on it: 4647 and 4648
// belong to the persian-record-quality and cross-source identity suites, which run on the same host.
const DETERMINISTIC_EMBEDDING_PORT = 4653;
const DETERMINISTIC_EMBEDDING_MODEL = 'deterministic-correspondence-embedding-1536';

/**
 * Concept dimensions, so a paraphrase is provably reachable and an unrelated document is provably
 * not. Without at least one concept dimension the double's token-hash part scores a short query
 * against a longer document at almost exactly `MIN_SEMANTIC_RESULT_SIMILARITY`, which would turn the
 * semantic arm's presence into a coin flip instead of a measurement.
 */
const CONCEPTS: ReadonlyArray<{ dim: number; patterns: readonly string[] }> = [
  // «عوارض» is the SEMANTIC-ONLY probe: it sets the tax dimension but appears in no fixture letter.
  { dim: 0, patterns: ['مالیات', 'ارزش افزوده', 'اظهارنامه', 'عوارض'] },
  { dim: 1, patterns: ['اجاره', 'ساختمان اداری'] },
  { dim: 2, patterns: ['پیمانکار', 'تسویه'] },
  { dim: 3, patterns: ['مرخصی', 'استحقاقی'] },
];
const CONCEPT_DIMENSIONS = 64;

/** The double: concept dimensions plus FNV-1a token hashes, L2-normalized exactly as a provider's. */
function deterministicVector(text: string): number[] {
  const vector = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
  const lowered = text.toLowerCase();

  for (const concept of CONCEPTS) {
    if (concept.patterns.some((pattern) => lowered.includes(pattern))) vector[concept.dim] = 1;
  }

  for (const token of lowered.split(/[^\p{L}\p{N}-]+/u)) {
    if (token.length === 0) continue;

    let hash = 2166136261;
    for (let index = 0; index < token.length; index += 1) {
      hash ^= token.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }

    vector[(Math.abs(hash) % (EMBEDDING_DIMENSIONS - CONCEPT_DIMENSIONS)) + CONCEPT_DIMENSIONS] +=
      0.35;
  }

  let norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
  if (norm === 0) {
    vector[EMBEDDING_DIMENSIONS - 1] = 1;
    norm = 1;
  }

  return vector.map((value) => value / norm);
}

// Set BEFORE any Nest module is compiled, so the production provider adapter reads this
// configuration and nothing else about it is faked: it still builds the request, still asserts the
// response width, and still classifies failures. 4647/4648 belong to the other search suites.
process.env.OPENAI_API_KEY = 'deterministic-correspondence-provider-key';
process.env.OPENAI_BASE_URL = `http://127.0.0.1:${DETERMINISTIC_EMBEDDING_PORT}/v1`;

const embeddingServer = createServer((req: IncomingMessage, res: ServerResponse) => {
  let body = '';
  req.on('data', (chunk) => {
    body += String(chunk);
  });

  req.on('end', () => {
    let inputs: string[] = [];
    try {
      const parsed = JSON.parse(body) as { input?: unknown };
      inputs = Array.isArray(parsed.input)
        ? (parsed.input as unknown[]).map(String)
        : [String(parsed.input ?? '')];
    } catch {
      inputs = [''];
    }

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        object: 'list',
        model: DETERMINISTIC_EMBEDDING_MODEL,
        data: inputs.map((text, index) => ({
          object: 'embedding',
          index,
          embedding: deterministicVector(text),
        })),
      })
    );
  });
});

/** The test guard: identity by header, exactly as the module's own E2E suite supplies it. */
class CorrSearchTestGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    if (context.getType() !== 'http') return true;

    const req = context.switchToHttp().getRequest<Request>();
    const userId = req.headers['x-user-id'] as string;
    if (!userId) throw new UnauthorizedException();
    (req as unknown as { user: { sub: string; userId: string } }).user = { sub: userId, userId };
    return true;
  }
}

/** The four subjects the fixtures use. Distinct enough that a query names one letter, not a family. */
const SUBJECT_TAX = 'اظهارنامه مالیات بر ارزش افزوده دوره بهار';
const SUBJECT_LEASE = 'قرارداد اجاره ساختمان اداری مرکزی';
const SUBJECT_DRAFT = 'پیش‌نویس یادداشت درباره تسویه با پیمانکار';
const SUBJECT_CONFIDENTIAL = 'گزارش محرمانه مالیات بر ارزش افزوده';

/**
 * THE BODY FIXTURES (PHASE SEARCH-CORRESPONDENCE-2).
 *
 * A phrase that occurs ONLY in a body is what proves body text is indexed at all, and a phrase that occurs
 * only in the LAST paragraph of a long body is what proves the coverage is COMPLETE rather than a prefix.
 * The payloads are the opposite case: content a reader never sees, which must be in neither the index nor
 * any response.
 */
const BODY_PHRASE_TAX = 'مصوبه هیئت مدیره درباره بازنگری نرخ حمل و نقل';
const BODY_PHRASE_LATE = 'بند پایانی درباره تجهیزات آزمایشگاه مرکزی';
const BODY_SCRIPT_PAYLOAD = 'PAYLOADSCRIPTNEVERINDEXED';
const BODY_STYLE_PAYLOAD = 'PAYLOADSTYLENEVERINDEXED';
const BODY_COMMENT_PAYLOAD = 'PAYLOADCOMMENTNEVERINDEXED';
const BODY_HIDDEN_PAYLOAD = 'PAYLOADHIDDENNEVERINDEXED';

/** A body phrase unique to the editable draft, in both of its versions. */
const BODY_PHRASE_DRAFT_OLD = 'نسخه نخست درباره تسویه با پیمانکار';
const BODY_PHRASE_DRAFT_NEW = 'نسخه بازنگری‌شده درباره تسویه نهایی با پیمانکار';

/** A body phrase unique to the confidential letter. */
const BODY_PHRASE_CONFIDENTIAL = 'محتوای محرمانه درباره پرونده مالیاتی ویژه';

/** The default body every letter gets unless its fixture says otherwise. */
const BODY = '<p>متن نامه آزمون برای جست‌وجوی سراسری</p>';

/**
 * A body long enough to need SEVERAL passages, whose LAST paragraph carries the phrase to find.
 *
 * Each paragraph is a realistic administrative sentence, and there are enough of them to exceed one window
 * of the platform projection bound - which is the whole point: a query for the final paragraph can only
 * succeed if the index covers the body completely.
 */
const LONG_BODY =
  Array.from(
    { length: 60 },
    (_, index) =>
      `<p>بند ${index + 1}: صورت‌جلسه هیئت مدیره درباره برنامه عملیاتی سال آینده و پیش‌بینی بودجه ${index + 1}</p>`
  ).join('') + `<p>${BODY_PHRASE_LATE}</p>`;

/** The tax letter body: the phrase to find, next to the payloads that must never be indexed. */
const BODY_TAX =
  `<p>${BODY_PHRASE_TAX}</p>` +
  `<script>var x='${BODY_SCRIPT_PAYLOAD}';</script>` +
  `<style>.a{content:'${BODY_STYLE_PAYLOAD}'}</style>` +
  `<!-- ${BODY_COMMENT_PAYLOAD} -->` +
  `<div style="display:none">${BODY_HIDDEN_PAYLOAD}</div>`;

/* =========================================================================================================
 * PHASE SEARCH-CORRESPONDENCE-3: THE ATTACHMENT FIXTURES
 *
 * WHY THE PERSIAN NAMES ARE INSERTED AT THE STORAGE LAYER RATHER THAN UPLOADED, AND WHY THAT IS DISCLOSED
 * ----------------------------------------------------------------------------------------------------
 * The upload path's own `safeFileName` reduces a client name to `[A-Za-z0-9._-]` before storing it, so a
 * Persian display name uploaded through `POST /correspondence/attachments` is stored as a run of underscores.
 * That is the MODULE's storage policy, not Search's, and this phase is forbidden from changing upload
 * validation — so the Persian-name fixtures are written as `LetterAttachment` rows directly, exactly as a
 * Unicode-preserving upload path would store them, and then projected by the REAL lifecycle: each one is
 * attached to a DRAFT that is then SENT through the module's own HTTP route, so the send hook builds the
 * passages. Nothing about the projection, the index, the SQL or the authorization is faked.
 *
 * The ASCII name is uploaded for real — through the HTTP route, into the real MinIO configured by
 * `.env.e2e` — precisely so the upload hook is exercised on its production path rather than only simulated.
 *
 * WHAT A FILE NAME IS TO THE INDEX — the fact every probe below relies on.
 * The projection puts the stored basename through the platform's ONE normalizer, exactly as it does body
 * text. That normalizer turns PUNCTUATION INTO A SPACE (deliberately: `پشتیبانی/فنی` must be two tokens),
 * so `قرارداد-نگهداری-آسانسور.pdf` is indexed as four tokens — `قرارداد`, `نگهداری`, `آسانسور`, `pdf` —
 * and `آسانسور` alone finds the letter. This is why a probe can name ONE word of a name and be sure it is
 * the file name, and not the body, that answered.
 * ====================================================================================================== */

/** A Persian display name whose words appear NOWHERE else in this corpus. */
const ATTACH_PERSIAN_NAME = 'قرارداد-نگهداری-آسانسور.pdf';
/** The one word in that name that identifies the letter: a filename-only probe. */
const ATTACH_PERSIAN_WORD = 'آسانسور';
/** A Latin name that ALSO appears in the letter's body, so one query must match both passages. */
const ATTACH_LATIN_NAME = 'maintenance-plan-final.xlsx';
/** The shared Latin token in the body and in that name. */
const ATTACH_SHARED_WORD = 'maintenance';
/** The name uploaded through the real HTTP route. ASCII, so the module's `safeFileName` leaves it unchanged. */
const ATTACH_UPLOAD_NAME = 'support-contract.pdf';
/** A name carrying a ZWNJ and PERSIAN DIGITS, so one probe can prove BOTH folds on the file-name family. */
const ATTACH_ZWNJ_NAME = `دستورکار-چهار${ZWNJ}ماهه-۱۴۰۵.pdf`;
/** The same name typed the sloppy way: no ZWNJ, ASCII digits, no extension. Both spellings must agree. */
const ATTACH_ZWNJ_QUERY = 'دستورکار-چهارماهه-1405';
/** The subject of the attached letter — chosen to share NO token with any attachment name. */
const SUBJECT_ATTACH = 'نامه اداری تجهیزات و تعمیرات';
/** The attached letter's body: Persian prose plus the ONE Latin token its attachment also carries. */
const BODY_ATTACH = `<p>برنامه ${ATTACH_SHARED_WORD} سالانه تجهیزات</p>`;
/**
 * Text that exists ONLY inside the uploaded file's BYTES.
 *
 * The whole point of this phase's boundary: it must never become searchable, because no extractor exists and
 * none was added.
 */
const ATTACHMENT_INLINE_SENTINEL = 'CONTENTONLYNEVERINDEXED';
/** A confidential letter's attachment, with a token that appears nowhere else. */
const ATTACH_CONFIDENTIAL_NAME = 'confidential-xzqv-audit.pdf';
/** The probe for it. `xzqv` occurs in no other fixture, body, subject or file name. */
const ATTACH_CONFIDENTIAL_WORD = 'xzqv';
/** Two attachments whose SHARED name token must still be ONE card, on one letter. */
const ATTACH_TWIN_NAMES = ['schema-draft-alpha.csv', 'schema-draft-beta.csv'];
/** The token both twins carry. */
const ATTACH_TWIN_WORD = 'schema-draft';
/** The token unique to the twin that is detached first, so its withdrawal is measurable on its own. */
const ATTACH_TWIN_FIRST_WORD = 'alpha';
/** The token unique to the twin whose ROW is deleted behind the module's back, for the stale-passage case. */
const ATTACH_TWIN_SECOND_WORD = 'beta';
/** The token of an index row planted for an attachment id that was NEVER attached to anything. */
const ATTACH_ORPHAN_WORD = 'orphanfilexzqv';

describe('Correspondence letter search source E2E (projection, authorization, tenancy, lifecycle)', () => {
  const runId = Date.now().toString(36);

  let app: INestApplication;
  let core: CorePrismaService;
  let corrDb: CorrespondencePrismaService;
  let registry: SearchSourceService;
  let adapter: LetterSearchSourceService;

  const createdTenants: string[] = [];
  const createdUsers: string[] = [];
  const createdLetterIds: string[] = [];

  let tenantAId: string;
  let tenantBId: string;
  let senderId: string;
  let recipientId: string;
  let strangerId: string;
  let managerAId: string;
  let managerBId: string;
  let foreignId: string;
  let foreignPeerId: string;
  let managerRoleId: string;
  let confidentialReadPermissionId: string;
  let withheldRolePermissionId: string | null = null;

  let taxLetterId: string;
  let taxLetterNumber: string;
  let leaseLetterId: string;
  let draftLetterId: string;
  let confidentialLetterId: string;
  let confidentialLetterNumber: string;
  let foreignLetterId: string;
  let foreignLetterNumber: string;

  /* ---- phase SEARCH-CORRESPONDENCE-3 fixtures ------------------------------------------------------------------ */

  /** Tenant A, sender → recipient: one uploaded file, one Persian name, one Latin name that its body also carries. */
  let attachedLetterId: string;
  let attachedLetterNumber: string;
  /** The row `POST /correspondence/attachments` created, i.e. the one that went through the real MinIO. */
  let uploadedAttachmentId: string;
  /** The Persian-named row, and the Latin-named row, inserted at the storage layer (see the constant block above). */
  let persianAttachmentId: string;
  let latinAttachmentId: string;
  /** The row whose stored name carries a ZWNJ and Persian digits, so the folds are measurable on this family. */
  let zwnjAttachmentId: string;
  /** The storage keys of the objects this suite really uploaded, so the bytes can be removed in `afterAll`. */
  const uploadedStorageKeys: string[] = [];

  /** A CONFIDENTIAL tenant-A letter with its own uniquely-named attachment. */
  let confidentialAttachedLetterId: string;

  /** The other tenancy's letter, carrying the SAME Persian file name as tenant A's. */
  let foreignAttachedLetterId: string;

  /** A tenant-A letter with TWO attachments whose names share a token, for the collapse case. */
  let twinAttachedLetterId: string;
  const twinAttachmentIds: string[] = [];

  /** An index row planted for an attachment id that was never attached, to measure the orphan case. */
  const orphanPassageIds: string[] = [];

  const get = (path: string, userId?: string) => {
    const req = request(app.getHttpServer()).get(path);
    return userId ? req.set('x-user-id', userId) : req;
  };
  const post = (path: string, userId?: string) => {
    const req = request(app.getHttpServer()).post(path);
    return userId ? req.set('x-user-id', userId) : req;
  };
  const patch = (path: string, userId?: string) => {
    const req = request(app.getHttpServer()).patch(path);
    return userId ? req.set('x-user-id', userId) : req;
  };
  const del = (path: string, userId?: string) => {
    const req = request(app.getHttpServer()).delete(path);
    return userId ? req.set('x-user-id', userId) : req;
  };

  const search = (q: string, userId: string, extra: Record<string, string | number> = {}) => {
    const params = new URLSearchParams({ q });
    for (const [key, value] of Object.entries(extra)) params.set(key, String(value));
    return get(`/search?${params.toString()}`, userId);
  };

  /** Every result that came from THIS module source - never a platform source row. */
  const letterResults = (body: SearchResponseDto): SearchResultDto[] =>
    body.results.filter((result) => result.sourceKey === CORRESPONDENCE_LETTER_SEARCH_SOURCE_KEY);

  const createDraft = async (callerId: string, overrides: Record<string, unknown> = {}) => {
    const res = await post('/correspondence/drafts', callerId).send({
      subject: SUBJECT_TAX,
      body: BODY,
      ...overrides,
    });
    expect(res.status).toBe(201);
    createdLetterIds.push(res.body.id);
    return res.body as { id: string; subject: string; status: string };
  };

  const sendDraft = (callerId: string, letterId: string, sendKey: string) =>
    post(`/correspondence/drafts/${letterId}/send`, callerId).send({ sendKey });

  const makeUser = async (tenantId: string, firstName: string) => {
    const user = await core.user.create({
      data: {
        tenantId,
        email: `corr-search-${Math.random().toString(36).slice(2)}-${runId}@example.com`,
        passwordHash: 'not-a-real-hash',
        firstName,
        lastName: 'آزمون',
      },
    });
    createdUsers.push(user.id);
    return user.id;
  };
  /**
   * THE INDEXED PASSAGES OF ONE LETTER, read with raw SQL because `embedding` is an Unsupported column.
   *
   * A letter is indexed as `${letterId}#0`, `${letterId}#1`, and so on - one row per window of readable
   * body text - so an assertion about the row of a letter has to say WHICH passage it means. Passage 0 is
   * the one that carries the four metadata fields.
   */
  const indexRows = async (letterId: string) =>
    core.$queryRaw<
      Array<{
        sourceType: string;
        sourceKey: string;
        sourceId: string;
        tenantId: string | null;
        searchText: string;
        hasEmbedding: boolean;
        embeddedAt: Date | null;
        embeddingModel: string | null;
      }>
    >`
      SELECT "sourceType"::text AS "sourceType", "sourceKey", "sourceId", "tenantId", "searchText",
             ("embedding" IS NOT NULL) AS "hasEmbedding",
             "embeddedAt", "embeddingModel"
      FROM "SearchDocument"
      WHERE "sourceKey" = ${CORRESPONDENCE_LETTER_SEARCH_SOURCE_KEY}
        AND "sourceId" LIKE ${`${letterId}#%`}
      ORDER BY "sourceId"
    `;

  /** Passage 0: the metadata-bearing row of one letter. */
  const indexRow = async (letterId: string) => (await indexRows(letterId))[0] ?? null;

  /** How many passages one letter holds. */
  const projectionCount = async (letterId: string) => (await indexRows(letterId)).length;

  /* ============================================================================================
   * PHASE SEARCH-CORRESPONDENCE-3 HELPERS
   * ========================================================================================== */

  /**
   * Writes a `LetterAttachment` row the way the STORAGE LAYER would, bypassing the upload route.
   *
   * Used only for the names the upload path cannot currently store verbatim (see the constant block).
   * Everything downstream is the real thing: the row is committed to `correspondence_db`, the letter is then
   * SENT through the module's own route, and the send hook projects the passage.
   */
  const attachAtStorageLayer = async (letterId: string, uploaderId: string, fileName: string) => {
    const attachment = await corrDb.letterAttachment.create({
      data: {
        letterId,
        uploadedBy: uploaderId,
        fileName,
        mimeType: 'application/octet-stream',
        size: 1024,
        storageKey: `correspondence/${letterId}/fixture/${encodeURIComponent(fileName)}`,
      },
    });
    return attachment.id;
  };

  /** The passage id of one attachment of one letter — the same arithmetic the adapter mints with. */
  const attachmentPassage = (letterId: string, attachmentId: string) =>
    letterAttachmentPassageId(letterId, attachmentId);

  /** The index row of ONE attachment passage, read with raw SQL for the same reason `indexRows` is. */
  const attachmentPassageRow = async (letterId: string, attachmentId: string) =>
    (
      await core.$queryRaw<
        Array<{ sourceId: string; searchText: string; tenantId: string | null }>
      >`
        SELECT "sourceId", "searchText", "tenantId"
        FROM "SearchDocument"
        WHERE "sourceKey" = ${CORRESPONDENCE_LETTER_SEARCH_SOURCE_KEY}
          AND "sourceId" = ${attachmentPassage(letterId, attachmentId)}
      `
    )[0] ?? null;

  /**
   * THE OPPOSITE OF A PROJECTION: plants an index row for an id the module would never mint.
   *
   * A reconciliation script has to be able to SEE a stale or orphan passage, and the only way to create a
   * representative one in a test is to write the row the platform's writer would have written if the letter's
   * attachment had still existed — which is exactly what a detach that failed halfway leaves behind. `embedding`
   * is deliberately left NULL: this row exists to prove it is UNREACHABLE, and giving it a vector would only
   * make the unreachability harder to attribute.
   */
  const plantPassageRow = async (
    sourceId: string,
    tenantId: string,
    searchText: string
  ): Promise<void> => {
    await core.$executeRaw`
      INSERT INTO "SearchDocument"
        ("id", "sourceType", "sourceId", "sourceKey", "tenantId", "searchText",
         "sourceUpdatedAt", "createdAt", "updatedAt")
      VALUES
        (${randomUUID()}, 'EXTERNAL'::"SearchSourceType", ${sourceId},
         ${CORRESPONDENCE_LETTER_SEARCH_SOURCE_KEY}, ${tenantId}, ${searchText},
         now(), now(), now())
    `;
    orphanPassageIds.push(sourceId);
  };

  beforeAll(async () => {
    await new Promise<void>((resolve) =>
      embeddingServer.listen(DETERMINISTIC_EMBEDDING_PORT, '127.0.0.1', resolve)
    );

    const moduleRef = await Test.createTestingModule({
      imports: [
        CorrespondenceModule,
        SearchModule,
        TrashModule,
        PrismaModule,
        RbacModule,
        TenantModule,
        // `CorrespondenceModule` registers an inbox source with the platform's home-inbox registry,
        // which is a GLOBAL module in the application graph (`InboxSourceModule`). A trimmed test graph
        // must import it once for the token to be resolvable, exactly as the composition root does.
        InboxSourceModule,
      ],
      providers: [
        TenantContextInterceptor,
        { provide: APP_INTERCEPTOR, useClass: TenantContextInterceptor },
        { provide: APP_GUARD, useClass: CorrSearchTestGuard },
        { provide: APP_GUARD, useClass: RolesGuard },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({ canActivate: () => true })
      .compile();

    app = moduleRef.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        forbidUnknownValues: true,
        transform: true,
        transformOptions: { enableImplicitConversion: true },
      })
    );
    await app.init();

    core = app.get(CorePrismaService);
    corrDb = app.get(CorrespondencePrismaService);
    registry = app.get(SearchSourceService);
    adapter = app.get(LetterSearchSourceService);

    const tenantA = await core.tenant.create({ data: { code: `corr-search-a-${runId}` } });
    const tenantB = await core.tenant.create({ data: { code: `corr-search-b-${runId}` } });
    createdTenants.push(tenantA.id, tenantB.id);
    tenantAId = tenantA.id;
    tenantBId = tenantB.id;

    senderId = await makeUser(tenantAId, 'فرستنده');
    recipientId = await makeUser(tenantAId, 'گیرنده');
    strangerId = await makeUser(tenantAId, 'غریبه');
    managerAId = await makeUser(tenantAId, 'مدیر الف');
    managerBId = await makeUser(tenantAId, 'مدیر ب');
    foreignId = await makeUser(tenantBId, 'کاربر سایر سازمان');
    foreignPeerId = await makeUser(tenantBId, 'همکار سایر سازمان');

    /**
     * THE PERMISSION REPAIR, AND WHY IT IS NEEDED (the same defect `hr-provisioning.ts` documents).
     *
     * `20260912120600_seed_correspondence_permission_grants` grants `correspondence.*` to SUPER_ADMIN
     * and ADMIN ONLY IF those roles already exist when it runs; `db:seed` creates the roles AFTER the
     * migrations, so on a freshly migrated database the grants were never written. This suite is about
     * the manager extension to letter visibility, so it repairs the grants the migration INTENDED —
     * idempotently, and for exactly two of the three permissions.
     *
     * `correspondence.confidential.read` IS DELIBERATELY NOT GRANTED. Withholding it is what makes the
     * confidential case measurable below: a manager here can read any ORDINARY letter in the tenant and
     * still cannot read a محرمانه one they are not a participant of.
     */
    const adminRole = await core.role.findUnique({ where: { name: 'ADMIN' as RoleName } });
    if (!adminRole) throw new Error('ADMIN role is not seeded');

    for (const permissionName of [
      Permissions.CORRESPONDENCE_MANAGE,
      Permissions.CORRESPONDENCE_CONFIDENTIAL_MANAGE,
    ]) {
      const permission = await core.permission.findUnique({ where: { name: permissionName } });
      if (!permission) throw new Error(`permission ${permissionName} is not seeded`);
      await core.rolePermission.createMany({
        data: [{ roleId: adminRole.id, permissionId: permission.id }],
        skipDuplicates: true,
      });
    }

    for (const managerId of [managerAId, managerBId]) {
      await core.userRole.create({ data: { userId: managerId, roleId: adminRole.id } });
    }
    managerRoleId = adminRole.id;

    /**
     * `correspondence.confidential.read` IS WITHHELD FOR THIS RUN — AND RESTORED IN `afterAll`.
     *
     * The manager case below is only SHARP if the manager genuinely lacks this entitlement: with it,
     * a tenant-wide manager may read محرمانه letters, which is the domain's documented behaviour and
     * proves nothing about the asymmetry. On this shared cluster the grant may already exist (the
     * migration that writes it is conditional on the roles existing at migration time), so the suite
     * MEASURES that state, removes the grant if it is there, and puts it back afterwards. Nothing
     * else about the seeded roles is touched.
     */
    const confidentialRead = await core.permission.findUnique({
      where: { name: Permissions.CORRESPONDENCE_CONFIDENTIAL_READ },
      select: { id: true },
    });
    if (!confidentialRead) throw new Error('correspondence.confidential.read is not seeded');
    confidentialReadPermissionId = confidentialRead.id;

    const existingGrant = await core.rolePermission.findFirst({
      where: { roleId: adminRole.id, permissionId: confidentialRead.id },
      select: { id: true },
    });
    if (existingGrant) {
      await core.rolePermission.delete({ where: { id: existingGrant.id } });
      withheldRolePermissionId = existingGrant.id;
    }

    // The tax letter: an ordinary, sent, tenant-A letter addressed to one recipient. Created, edited
    // and sent through the module's OWN routes, so every projection below is a lifecycle hook's work.
    const taxDraft = await createDraft(senderId, { category: 'مکاتبات اداری', body: BODY_TAX });
    taxLetterId = taxDraft.id;
    const taxUpdated = await patch(`/correspondence/drafts/${taxLetterId}`, senderId).send({
      recipientIds: [recipientId],
    });
    expect(taxUpdated.status).toBe(200);
    const taxSent = await sendDraft(senderId, taxLetterId, `corr-search-${runId}-tax`);
    expect(taxSent.status).toBe(200);
    taxLetterNumber = taxSent.body.letterNumber;
    expect(taxLetterNumber).toMatch(/^AR-\d{4}-\d{5}$/);

    // The lease letter: a second ordinary letter, so a query can have to choose.
    const leaseDraft = await createDraft(senderId, {
      subject: SUBJECT_LEASE,
      category: 'قرارداد',
      // LONG ON PURPOSE: enough paragraphs that the body needs several passages, with the phrase to find in
      // the LAST of them - so a prefix-only index fails this fixture.
      body: LONG_BODY,
    });
    leaseLetterId = leaseDraft.id;
    const leaseUpdated = await patch(`/correspondence/drafts/${leaseLetterId}`, senderId).send({
      recipientIds: [recipientId],
    });
    expect(leaseUpdated.status).toBe(200);
    const leaseSent = await sendDraft(senderId, leaseLetterId, `corr-search-${runId}-lease`);
    expect(leaseSent.status).toBe(200);

    // The draft: owned by the sender, never sent, carries no number.
    draftLetterId = (
      await createDraft(senderId, {
        subject: SUBJECT_DRAFT,
        category: 'یادداشت',
        body: `<p>${BODY_PHRASE_DRAFT_OLD}</p>`,
      })
    ).id;

    // The confidential letter: authored by managerA (the only holder of
    // `correspondence.confidential.manage` here) and addressed to the recipient.
    const confidentialDraft = await createDraft(managerAId, {
      subject: SUBJECT_CONFIDENTIAL,
      classification: 'CONFIDENTIAL',
      recipientIds: [recipientId],
      category: 'مکاتبات اداری',
      body: `<p>${BODY_PHRASE_CONFIDENTIAL}</p>`,
    });
    confidentialLetterId = confidentialDraft.id;
    const confidentialSent = await sendDraft(
      managerAId,
      confidentialLetterId,
      `corr-search-${runId}-conf`
    );
    expect(confidentialSent.status).toBe(200);
    confidentialLetterNumber = confidentialSent.body.letterNumber;

    // Another TENANCY's letter, with the SAME subject as tenant A's tax letter: the isolation case.
    const foreignDraft = await createDraft(foreignId, { category: 'مکاتبات اداری' });
    foreignLetterId = foreignDraft.id;
    const foreignUpdated = await patch(`/correspondence/drafts/${foreignLetterId}`, foreignId).send(
      {
        recipientIds: [foreignPeerId],
      }
    );
    expect(foreignUpdated.status).toBe(200);
    const foreignSent = await sendDraft(foreignId, foreignLetterId, `corr-search-${runId}-b`);
    expect(foreignSent.status).toBe(200);
    foreignLetterNumber = foreignSent.body.letterNumber;

    /* ====================================================================================================
     * THE ATTACHMENT FIXTURES
     * ================================================================================================== */

    // ONE draft, THREE attachments of three different kinds — an uploaded file, a Persian name, a Latin name
    // its own body repeats — so the aggregation cases below have something real to collapse.
    const attachedDraft = await createDraft(senderId, {
      subject: SUBJECT_ATTACH,
      category: 'مکاتبات اداری',
      body: BODY_ATTACH,
    });
    attachedLetterId = attachedDraft.id;

    // (a) THE REAL UPLOAD. `POST /correspondence/attachments` on the DRAFT, through Multer and the module's
    //     own service into the real MinIO of this environment, with bytes that contain the sentinel. The hook
    //     under test fires inside this call, so the passage asserted below is the route's own work.
    const uploaded = await post('/correspondence/attachments', senderId)
      .field('letterId', attachedLetterId)
      .attach(
        'file',
        Buffer.from(
          `%PDF-1.4\n% ${ATTACHMENT_INLINE_SENTINEL}\nstream ${ATTACHMENT_INLINE_SENTINEL}\n`,
          'utf8'
        ),
        { filename: ATTACH_UPLOAD_NAME, contentType: 'application/pdf' }
      );
    expect(uploaded.status).toBe(201);
    uploadedAttachmentId = uploaded.body.id;
    expect(uploaded.body.fileName).toBe(ATTACH_UPLOAD_NAME);

    uploadedStorageKeys.push(
      (
        await corrDb.letterAttachment.findUniqueOrThrow({
          where: { id: uploadedAttachmentId },
          select: { storageKey: true },
        })
      ).storageKey
    );

    // (b/c) THE TWO UNICODE NAMES, written at the storage layer while the letter is STILL A DRAFT, so the send
    //       below is what projects them — the module's own lifecycle, not a test-side refresh.
    persianAttachmentId = await attachAtStorageLayer(
      attachedLetterId,
      senderId,
      ATTACH_PERSIAN_NAME
    );
    latinAttachmentId = await attachAtStorageLayer(attachedLetterId, senderId, ATTACH_LATIN_NAME);
    zwnjAttachmentId = await attachAtStorageLayer(attachedLetterId, senderId, ATTACH_ZWNJ_NAME);

    const attachedRecipients = await patch(
      `/correspondence/drafts/${attachedLetterId}`,
      senderId
    ).send({
      recipientIds: [recipientId],
    });
    expect(attachedRecipients.status).toBe(200);
    const attachedSent = await sendDraft(senderId, attachedLetterId, `corr-search-${runId}-attach`);
    expect(attachedSent.status).toBe(200);
    attachedLetterNumber = attachedSent.body.letterNumber;

    // The CONFIDENTIAL letter, by the only holder of `correspondence.confidential.manage` in this run.
    const confidentialAttachedDraft = await createDraft(managerAId, {
      subject: `${SUBJECT_ATTACH} محرمانه`,
      classification: 'CONFIDENTIAL',
      category: 'مکاتبات اداری',
    });
    confidentialAttachedLetterId = confidentialAttachedDraft.id;
    await attachAtStorageLayer(confidentialAttachedLetterId, managerAId, ATTACH_CONFIDENTIAL_NAME);
    const confidentialAttachedRecipients = await patch(
      `/correspondence/drafts/${confidentialAttachedLetterId}`,
      managerAId
    ).send({ recipientIds: [recipientId] });
    expect(confidentialAttachedRecipients.status).toBe(200);
    const confidentialAttachedSent = await sendDraft(
      managerAId,
      confidentialAttachedLetterId,
      `corr-search-${runId}-conf-attach`
    );
    expect(confidentialAttachedSent.status).toBe(200);

    // The OTHER TENANCY's letter, carrying the SAME Persian name. A file name is not a key, so this must be
    // findable by tenant B and invisible to tenant A.
    const foreignAttachedDraft = await createDraft(foreignId, {
      subject: SUBJECT_ATTACH,
      category: 'مکاتبات اداری',
    });
    foreignAttachedLetterId = foreignAttachedDraft.id;
    await attachAtStorageLayer(foreignAttachedLetterId, foreignId, ATTACH_PERSIAN_NAME);
    const foreignAttachedRecipients = await patch(
      `/correspondence/drafts/${foreignAttachedLetterId}`,
      foreignId
    ).send({ recipientIds: [foreignPeerId] });
    expect(foreignAttachedRecipients.status).toBe(200);
    const foreignAttachedSent = await sendDraft(
      foreignId,
      foreignAttachedLetterId,
      `corr-search-${runId}-b-attach`
    );
    expect(foreignAttachedSent.status).toBe(200);

    // TWO attachments whose names share one token, uploaded through the REAL route onto a DRAFT. A draft is
    // not an accident of the fixture: `remove` (below) only accepts a file on a DRAFT or READY_TO_SEND letter,
    // so detaching — the lifecycle event this family has that the body family does not — needs a letter that is
    // still editable. The upload hook is what projects these passages, so both exist before the test starts.
    const twinDraft = await createDraft(senderId, {
      subject: SUBJECT_ATTACH,
      category: 'مکاتبات اداری',
    });
    twinAttachedLetterId = twinDraft.id;
    for (const name of ATTACH_TWIN_NAMES) {
      const twinUpload = await post('/correspondence/attachments', senderId)
        .field('letterId', twinAttachedLetterId)
        .attach('file', Buffer.from('col,val\n۱,۲\n', 'utf8'), {
          filename: name,
          contentType: 'text/csv',
        });
      expect(twinUpload.status).toBe(201);
      expect(twinUpload.body.fileName).toBe(name);
      twinAttachmentIds.push(twinUpload.body.id);
      uploadedStorageKeys.push(
        (
          await corrDb.letterAttachment.findUniqueOrThrow({
            where: { id: twinUpload.body.id },
            select: { storageKey: true },
          })
        ).storageKey
      );
    }
  });

  afterAll(async () => {
    // The entitlement this suite withheld for its manager case is put back exactly as it was found.
    if (withheldRolePermissionId) {
      await core.rolePermission.createMany({
        data: [
          {
            id: withheldRolePermissionId,
            roleId: managerRoleId,
            permissionId: confidentialReadPermissionId,
          },
        ],
        skipDuplicates: true,
      });
    }

    // THE OBJECTS THIS SUITE WROTE TO MINIO ARE REMOVED EXPLICITLY. Deleting the `LetterAttachment` ROW (which
    // the letter cascade below does) deliberately does NOT delete the byte — the module's own delete path is
    // what normally pairs them — so a real upload left behind would accumulate in the shared DEV bucket for
    // every run. Best-effort: the assertions this suite cares about are already finished by now.
    if (uploadedStorageKeys.length > 0) {
      const storage = app?.get<IStorageProvider>('IStorageProvider');
      for (const storageKey of uploadedStorageKeys) {
        try {
          await storage?.delete(storageKey);
        } catch {
          // A missing object or an unreachable bucket must never fail the teardown of the suite.
        }
      }
    }

    // STRICTLY SCOPED CLEANUP: only rows this suite created. Letters cascade to their recipients,
    // attachments, referrals and tracking events; the projections are removed by the id list the
    // suite itself collected. Nothing shared is touched, and the trash rows created by the soft-delete
    // scenario go with the letters they point at.
    if (orphanPassageIds.length > 0) {
      await core.$executeRaw`
        DELETE FROM "SearchDocument"
        WHERE "sourceKey" = ${CORRESPONDENCE_LETTER_SEARCH_SOURCE_KEY}
          AND "sourceId" = ANY(${orphanPassageIds})
      `;
    }
    if (createdLetterIds.length > 0) {
      await core.$executeRaw`
        DELETE FROM "SearchDocument"
        WHERE "sourceKey" = ${CORRESPONDENCE_LETTER_SEARCH_SOURCE_KEY}
          AND split_part("sourceId", '#', 1) = ANY(${createdLetterIds})
      `;
      await core.trashItem.deleteMany({ where: { entityId: { in: createdLetterIds } } });
      await corrDb.letter.deleteMany({ where: { id: { in: createdLetterIds } } });
    }
    if (createdUsers.length > 0) {
      await core.userRole.deleteMany({ where: { userId: { in: createdUsers } } });
      await core.user.deleteMany({ where: { id: { in: createdUsers } } });
    }
    if (createdTenants.length > 0) {
      await core.tenant.deleteMany({ where: { id: { in: createdTenants } } });
    }

    await app?.close();
    await new Promise<void>((resolve) => embeddingServer.close(() => resolve()));
  });

  it('registers the source and makes it available to a tenancy that holds NO module enrolment', async () => {
    const descriptors = registry.list();

    expect(descriptors.map((descriptor) => descriptor.key)).toContain(
      CORRESPONDENCE_LETTER_SEARCH_SOURCE_KEY
    );

    // The availability gate, decided by the REAL registry. Neither fixture tenant has a single
    // `ModuleRegistrationTenant` row — and the source is available anyway, which is the measured form
    // of the descriptor's finding: correspondence has no module gate to fail.
    const enrolments = await core.moduleRegistrationTenant.count({
      where: { tenantId: tenantAId },
    });
    expect(enrolments).toBe(0);

    const available = await registry.availableSourceKeys();
    expect(available.has(CORRESPONDENCE_LETTER_SEARCH_SOURCE_KEY)).toBe(true);
  });

  it('indexes the SENT letter as an EXTERNAL row of this source, in the right tenant, with a real vector', async () => {
    const row = await indexRow(taxLetterId);

    expect(row).not.toBeNull();
    expect(row!.sourceType).toBe('EXTERNAL');
    expect(row!.sourceKey).toBe(CORRESPONDENCE_LETTER_SEARCH_SOURCE_KEY);
    expect(row!.sourceId).toBe(`${taxLetterId}#0`);
    expect(row!.tenantId).toBe(tenantAId);
    expect(row!.hasEmbedding).toBe(true);
    expect(row!.embeddedAt).toBeInstanceOf(Date);
    // The model TAG is the gateway's own configured model (the env-bootstrap default here), not the
    // name the test double echoes back: it describes which model the platform BELIEVED it was calling,
    // and the vector itself came from the deterministic double behind `OPENAI_BASE_URL`.
    expect(row!.embeddingModel).toBeTruthy();

    // The four allowlisted fields, and the number which only EXISTS after the send.
    expect(row!.searchText).toContain(SUBJECT_TAX);
    expect(row!.searchText).toContain('مکاتبات اداری');
    expect(row!.searchText).toContain('ارسال شده');
    // The number reaches the index through the platform's normalization, so the assertion compares
    // against the normalized form — the same string the query path searches with.
    expect(row!.searchText).toContain(normalizeForQuery(taxLetterNumber));
  });

  it('indexes READABLE body text and never markup, script, style, comment or hidden content', async () => {
    const rows = await indexRows(taxLetterId);

    expect(rows.length).toBeGreaterThanOrEqual(1);

    // The write path sanitized the body before it was stored, so the script/style/comment payloads never
    // reached the column; the extractor is what removes them when a body arrives unsanitized (proven in the
    // unit spec, which bypasses the sanitizer). This asserts the OUTCOME at the index: none of it is there.
    const stored = await corrDb.letter.findUnique({
      where: { id: taxLetterId },
      select: { bodyHtml: true },
    });
    const storedHtml = stored?.bodyHtml ?? '';

    const indexed = rows.map((row) => row.searchText).join(' \n ');

    // The body-only phrase is indexed, through the platform normalizer.
    expect(indexed).toContain(normalizeForQuery(BODY_PHRASE_TAX).split(' ')[0]);
    // No markup and none of the excluded payloads are.
    expect(indexed).not.toContain('<p>');
    expect(indexed).not.toContain('&lt;');
    for (const payload of [BODY_SCRIPT_PAYLOAD, BODY_STYLE_PAYLOAD]) {
      expect(indexed).not.toContain(payload.toLowerCase());
      expect(storedHtml).not.toContain(payload);
    }

    // The hidden DIV is a DIFFERENT case, and the honest reading is worth stating: the write-path sanitizer
    // strips the ATTRIBUTE and keeps the text, so that sentence is readable - and correctly indexed. Content
    // hidden by markup the sanitizer cannot reach is covered by the legacy-row case below.

    // And the excluded COLUMNS still cannot be reached: the row has no column for a participant, an
    // attachment or a workflow internal, and the tenant id is a resident of the filter, not of the text.
    expect(JSON.stringify(rows)).not.toContain(senderId);
    expect(JSON.stringify(rows)).not.toContain(recipientId);
    expect(indexed).not.toContain('SENT');
    expect(Object.keys(rows[0]).sort()).toEqual([
      'embeddedAt',
      'embeddingModel',
      'hasEmbedding',
      'searchText',
      'sourceId',
      'sourceKey',
      'sourceType',
      'tenantId',
    ]);
  });

  it('runs against a real pgvector column, a real operator and the configured dimension', async () => {
    const extension = await core.$queryRaw<Array<{ version: string }>>`
      SELECT extversion AS version FROM pg_extension WHERE extname = 'vector'
    `;
    expect(extension[0]?.version).toBeTruthy();

    const column = await core.$queryRaw<Array<{ type: string }>>`
      SELECT format_type(atttypid, atttypmod) AS type
      FROM pg_attribute
      WHERE attrelid = '"SearchDocument"'::regclass AND attname = 'embedding'
    `;
    expect(column[0]?.type).toBe(`vector(${EMBEDDING_DIMENSIONS})`);

    // THE OPERATOR ITSELF, against the real column and the real row: the stored vector's nearest
    // neighbours by cosine distance are the rows carrying that exact vector, at distance 0.
    //
    // MORE THAN ONE ROW CAN BE AT DISTANCE ZERO, and measurably is: numbering is per tenant, so tenant
    // B's letter mints the same `AR-…` number as tenant A's, and two projections with the same
    // number+subject+category+status label are the same text and therefore the same deterministic
    // vector. The assertion is therefore "this letter is among the exact matches", which is what the
    // operator can prove — not "it is the only one", which the fixture's own symmetry forbids.
    const nearest = await core.$queryRaw<Array<{ sourceId: string; distance: number }>>`
      SELECT "sourceId", (("embedding" <=> (SELECT "embedding" FROM "SearchDocument"
              WHERE "sourceKey" = ${CORRESPONDENCE_LETTER_SEARCH_SOURCE_KEY}
                AND "sourceId" = ${taxLetterId + '#0'}))::float8) AS distance
      FROM "SearchDocument"
      WHERE "sourceKey" = ${CORRESPONDENCE_LETTER_SEARCH_SOURCE_KEY} AND "embedding" IS NOT NULL
      ORDER BY "embedding" <=> (SELECT "embedding" FROM "SearchDocument"
              WHERE "sourceKey" = ${CORRESPONDENCE_LETTER_SEARCH_SOURCE_KEY}
                AND "sourceId" = ${taxLetterId + '#0'})
      LIMIT 5
    `;
    const exact = nearest.filter((row) => Math.abs(row.distance) < 1e-6);
    expect(exact.map((row) => row.sourceId)).toContain(`${taxLetterId}#0`);
    expect(nearest[0]?.distance).toBeCloseTo(0, 6);

    // INDEX EVIDENCE, AS A SEPARATE FACT FROM OPERATOR EVIDENCE. The HNSW index on the vector column
    // exists, with the operator class `<=>` uses, and so does the GIN index the lexical arm needs.
    const indexes = await core.$queryRaw<Array<{ indexname: string; indexdef: string }>>`
      SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'SearchDocument'
    `;
    const embeddingIndex = indexes.find((row) => row.indexname === 'SearchDocument_embedding_idx');
    expect(embeddingIndex?.indexdef).toContain('hnsw');
    expect(embeddingIndex?.indexdef).toContain('vector_cosine_ops');
    expect(indexes.some((row) => row.indexname === 'SearchDocument_searchVector_idx')).toBe(true);

    // The plan for the same statement, MEASURED rather than assumed: the report states whether the
    // planner chose the index at this cluster's corpus size. Whether it did is data-volume dependent,
    // so this assertion only proves the statement was really planned by PostgreSQL.
    const plan = await core.$queryRaw<Array<Record<string, unknown>>>`
      EXPLAIN (FORMAT JSON)
      SELECT "sourceId" FROM "SearchDocument"
      WHERE "embedding" IS NOT NULL
      ORDER BY "embedding" <=> (SELECT "embedding" FROM "SearchDocument"
              WHERE "sourceKey" = ${CORRESPONDENCE_LETTER_SEARCH_SOURCE_KEY}
                AND "sourceId" = ${taxLetterId + '#0'})
      LIMIT 5
    `;
    expect(plan[0]).toBeDefined();
    expect(JSON.stringify(plan[0])).toContain('Plan');
  });

  it('finds the sent letter by a Persian subject query through the real endpoint', async () => {
    const res = await search('اظهارنامه مالیات بر ارزش افزوده', senderId);

    expect(res.status).toBe(200);
    expect(res.body.mode).toBe('HYBRID');
    expect(res.body.degraded).toBe(false);

    const found = letterResults(res.body);
    expect(found).toHaveLength(1);
    expect(found[0].sourceId).toBe(taxLetterId);
    expect(found[0].sourceType).toBe('EXTERNAL');
    expect(found[0].sourceKey).toBe(CORRESPONDENCE_LETTER_SEARCH_SOURCE_KEY);
    expect(found[0].title).toBe(`${taxLetterNumber} — ${SUBJECT_TAX}`);
    expect(found[0].navigation.href).toBe(`/admin/correspondence/${taxLetterId}`);
    expect(found[0].matchedBy.lexical).toBe(true);
    expect(found[0].snippet.length).toBeGreaterThan(0);
  });

  it('normalizes Persian spelling: a ZWNJ-free query still finds the document, and Persian digits find the number', async () => {
    // The draft's subject contains a ZWNJ («پیش‌نویس»); the query does not. The platform's ONE
    // normalizer deletes it on both sides, so the two are the same token.
    const withoutZwnj = await search('پیشنویس یادداشت درباره تسویه با پیمانکار', senderId);
    expect(letterResults(withoutZwnj.body).map((result) => result.sourceId)).toEqual([
      draftLetterId,
    ]);

    // The official number typed with Persian digits, which the extractor folds before matching.
    const persianDigits = taxLetterNumber.replace(/[0-9]/g, (digit) => '۰۱۲۳۴۵۶۷۸۹'[Number(digit)]);
    const digits = await search(persianDigits, senderId);
    expect(letterResults(digits.body).map((result) => result.sourceId)).toEqual([taxLetterId]);
  });

  it('finds the letter by its exact official number, through the identifier arm', async () => {
    const res = await search(taxLetterNumber, senderId);

    const found = letterResults(res.body);
    expect(found.map((result) => result.sourceId)).toEqual([taxLetterId]);
    expect(found[0].matchedBy.lexical).toBe(true);
  });

  it('does NOT answer a letter number that exists nowhere with somebody else’s letter', async () => {
    const res = await search('AR-1405-99999', senderId);

    // The identifier constraint: inside the namespace that declared `correspondence-letter-number`,
    // only the identifier arm may retrieve a candidate. The number exists nowhere, so the arm returns
    // nothing and every semantic neighbour the vector arm offered is dropped.
    expect(letterResults(res.body)).toEqual([]);

    const invented = await search('AR-1405-00001', strangerId);
    expect(letterResults(invented.body)).toEqual([]);
  });

  it('finds a semantically related letter the lexical arm cannot see (deterministic provider)', async () => {
    const res = await search('عوارض', senderId);

    const found = letterResults(res.body);
    expect(found.map((result) => result.sourceId)).toEqual([taxLetterId]);
    expect(found[0].matchedBy.semantic).toBe(true);
    expect(found[0].matchedBy.lexical).toBe(false);
  });

  it('returns the letter in HYBRID mode when both arms find it', async () => {
    const res = await search('مالیات بر ارزش افزوده', senderId);

    const found = letterResults(res.body);
    expect(found.map((result) => result.sourceId)).toEqual([taxLetterId]);
    expect(found[0].matchedBy).toEqual({ lexical: true, semantic: true });
    expect(res.body.mode).toBe('HYBRID');
  });

  it('does not return a letter for a query about another domain (no generic vocabulary was indexed)', async () => {
    const res = await search('مرخصی استحقاقی', senderId);

    expect(letterResults(res.body)).toEqual([]);
  });

  it('gives a same-tenant stranger NOTHING: no result, no count, no source count', async () => {
    const res = await search('اظهارنامه مالیات بر ارزش افزوده', strangerId);

    expect(res.status).toBe(200);
    expect(res.body.results).toEqual([]);
    expect(res.body.count).toBe(0);
    expect(res.body.hasMore).toBe(false);
    expect(res.body.sourceCounts.EXTERNAL ?? 0).toBe(0);
    expect(Array.isArray(res.body.intents)).toBe(true);
  });

  it('refuses a stranger the letter it knows the exact number of', async () => {
    const res = await search(taxLetterNumber, strangerId);

    expect(res.body.results).toEqual([]);
    expect(JSON.stringify(res.body)).not.toContain(SUBJECT_TAX);
    expect(JSON.stringify(res.body)).not.toContain(taxLetterId);
  });

  it('keeps another tenancy out: neither the shared subject nor the exact number crosses tenants', async () => {
    // Tenant B holds its OWN letter with the SAME subject, so the only thing separating them is the
    // platform's tenant predicate plus this source's own tenant-scoped read.
    const theirs = await search(SUBJECT_TAX, foreignId);
    const theirLetters = letterResults(theirs.body).map((result) => result.sourceId);
    expect(theirLetters).toEqual([foreignLetterId]);

    // NUMBERING IS PER TENANT (`@@unique([tenantId, letterNumber])`), so tenant B mints the SAME
    // `AR-<year>-<seq>` strings as tenant A. That is exactly why the isolation assertion is about
    // WHICH letters come back, not about an empty page: tenant B's own number must never resolve to
    // tenant A's letter, and vice versa.
    const crossTenant = await search(taxLetterNumber, foreignId);
    expect(letterResults(crossTenant.body).map((result) => result.sourceId)).not.toContain(
      taxLetterId
    );
    expect(JSON.stringify(crossTenant.body)).not.toContain(taxLetterId);

    const otherWay = await search(foreignLetterNumber, senderId);
    expect(letterResults(otherWay.body).map((result) => result.sourceId)).not.toContain(
      foreignLetterId
    );
    expect(JSON.stringify(otherWay.body)).not.toContain(foreignLetterId);
  });

  it('follows the domain rule for the manager extension: tenant-wide ORDINARY letters only', async () => {
    // A manager (holding `correspondence.manage`, WITHOUT `correspondence.confidential.read`) who is a
    // participant of nothing: the ordinary sent letters are tenant-wide readable, and the محرمانه one
    // is NOT — the same asymmetry the letter's own detail page applies.
    const ordinary = await search('اظهارنامه مالیات بر ارزش افزوده', managerBId);
    expect(letterResults(ordinary.body).map((result) => result.sourceId)).toEqual([taxLetterId]);

    const confidential = await search(SUBJECT_CONFIDENTIAL, managerBId);
    // The confidential SUBJECT also occurs in the ordinary tax letter, so this asserts the precise
    // claim: the محرمانه letter itself is not among this manager's results.
    expect(letterResults(confidential.body).map((result) => result.sourceId)).not.toContain(
      confidentialLetterId
    );

    // The recipient IS a participant of the confidential letter, so no extra entitlement is needed —
    // and the ordinary tax letter they also received is legitimately in the same result set, because
    // the confidential subject shares its vocabulary with it.
    const participant = await search(SUBJECT_CONFIDENTIAL, recipientId);
    expect(letterResults(participant.body).map((result) => result.sourceId)).toContain(
      confidentialLetterId
    );

    // And its author sees their own.
    const author = await search(confidentialLetterNumber, managerAId);
    expect(letterResults(author.body).map((result) => result.sourceId)).toEqual([
      confidentialLetterId,
    ]);
  });

  it('treats a projection as a CANDIDATE: an orphan or stale row authorizes nothing and leaks no signal', async () => {
    // A projection for a letter id that does not exist at all — the shape a cross-database failure
    // would leave behind. It is inserted directly, because no production path can create it.
    const ghostId = `ghost-${runId}`;
    await core.$executeRaw`
      INSERT INTO "SearchDocument" ("id", "sourceType", "sourceKey", "sourceId", "tenantId",
                                   "searchText", "sourceUpdatedAt", "createdAt", "updatedAt")
      VALUES (gen_random_uuid(), 'EXTERNAL'::"SearchSourceType",
              ${CORRESPONDENCE_LETTER_SEARCH_SOURCE_KEY}, ${ghostId}, ${tenantAId},
              ${'پیمانکار تسویه ghost'}, now(), now(), now())
    `;

    try {
      const res = await search('پیمانکار تسویه', senderId);

      // The candidate was retrieved by the index — and then authorized away, because the adapter
      // re-reads the authoritative row and there is none.
      expect(letterResults(res.body).map((result) => result.sourceId)).not.toContain(ghostId);
      expect(JSON.stringify(res.body)).not.toContain(ghostId);
    } finally {
      await core.$executeRaw`DELETE FROM "SearchDocument" WHERE "sourceId" = ${ghostId}`;
    }
  });

  it('reports counts, source counts and paging over the AUTHORIZED set only', async () => {
    // «ارسال شده» is the status label projected into EVERY sent letter, so the sender's visible set is
    // exactly the ORDINARY sent letters of this tenancy: the confidential ones are not theirs and the
    // drafts are not sent. Phase SEARCH-CORRESPONDENCE-3 added one more ordinary sent letter (the letter
    // with the four attachments), which is why the expected set is named rather than counted by hand — the
    // CLAIM under test is that authorization runs BEFORE every number the caller can see, and it is
    // measured against whatever the fixtures actually are.
    const visibleSent = [taxLetterId, leaseLetterId, attachedLetterId];
    const page = await search('ارسال شده', senderId, { limit: 1 });

    expect(page.body.results).toHaveLength(1);
    expect(page.body.count).toBe(1);
    expect(page.body.hasMore).toBe(true);
    expect(page.body.sourceCounts.EXTERNAL).toBe(visibleSent.length);

    const full = await search('ارسال شده', senderId, { limit: 10 });
    const ids = letterResults(full.body).map((result) => result.sourceId);
    expect(ids.sort()).toEqual([...visibleSent].sort());
    expect(full.body.count).toBe(visibleSent.length);
    expect(full.body.hasMore).toBe(false);
    expect(full.body.sourceCounts.EXTERNAL).toBe(visibleSent.length);
  });

  it('shows the draft to its sender, to a tenant manager (ordinary letters are tenant-wide), and to nobody else', async () => {
    const mine = await search(SUBJECT_DRAFT, senderId);
    expect(letterResults(mine.body).map((result) => result.sourceId)).toEqual([draftLetterId]);

    // The recipient is an edge on OTHER letters; on this one they have none.
    const recipient = await search(SUBJECT_DRAFT, recipientId);
    expect(letterResults(recipient.body)).toEqual([]);

    const stranger = await search(SUBJECT_DRAFT, strangerId);
    expect(letterResults(stranger.body)).toEqual([]);

    // `correspondence.manage` is tenant-wide read of ORDINARY letters, drafts included — the domain's
    // own rule, applied by the adapter rather than reinterpreted by it.
    const manager = await search(SUBJECT_DRAFT, managerBId);
    expect(letterResults(manager.body).map((result) => result.sourceId)).toEqual([draftLetterId]);
  });

  it('re-projects when a searchable field changes, and stops answering the old value', async () => {
    const revised = 'یادداشت بازنگری‌شده درباره تسویه با پیمانکار';
    const updated = await patch(`/correspondence/drafts/${draftLetterId}`, senderId).send({
      subject: revised,
    });
    expect(updated.status).toBe(200);

    const row = await indexRow(draftLetterId);
    // The index stores NORMALIZED text (the platform's ONE pipeline), so these assertions compare
    // against the same normalization the query path applies: a raw literal carrying a ZWNJ never
    // appears in it, which is also why the searches below still find the document.
    expect(row!.searchText).toContain(normalizeForQuery(revised));
    expect(row!.searchText).not.toContain(normalizeForQuery(SUBJECT_DRAFT));

    const found = await search(revised, senderId);
    expect(letterResults(found.body).map((result) => result.sourceId)).toEqual([draftLetterId]);

    const stale = await search(SUBJECT_DRAFT, senderId);
    // A probe that uses the OLD title can still reach the letter by MEANING (the deterministic double
    // scores a near-identical sentence highly), so the assertion is not "nothing is found" — it is the
    // one that matters: the value the projection no longer carries must not come back on any card.
    for (const result of letterResults(stale.body)) {
      expect(normalizeForQuery(result.title)).not.toContain(normalizeForQuery('پیش‌نویس'));
    }
  });

  it('removes a soft-deleted letter from ordinary search, and re-projects it on restore', async () => {
    const removed = await del(`/correspondence/drafts/${draftLetterId}`, senderId);
    expect(removed.status).toBe(200);

    // The authoritative state moved AND the projection was withdrawn by the lifecycle hook.
    expect(await projectionCount(draftLetterId)).toBe(0);

    const afterDelete = await search('یادداشت بازنگری‌شده درباره تسویه با پیمانکار', senderId);
    expect(letterResults(afterDelete.body)).toEqual([]);

    const trashItem = await core.trashItem.findFirst({
      where: { entityId: draftLetterId, entityType: 'CORRESPONDENCE_DRAFT' },
      select: { id: true },
    });
    expect(trashItem).not.toBeNull();

    // The REAL trash route, so the owning module's registered restore handler is what runs.
    const restored = await post(`/trash/${trashItem!.id}/restore`, senderId).send({});
    expect(restored.status).toBe(200);

    // The same probe, as the sender: the letter is searchable again, and its projection is back.
    const restoredSearch = await search('یادداشت بازنگری‌شده درباره تسویه با پیمانکار', senderId);
    expect(letterResults(restoredSearch.body).map((result) => result.sourceId)).toEqual([
      draftLetterId,
    ]);
    expect(await projectionCount(draftLetterId)).toBe(1);
  });

  it('re-projects on a workflow transition, and the new status is what the index carries', async () => {
    // The restored letter is a DRAFT again, which is what makes this transition legal: READY_TO_SEND →
    // DRAFT is NOT in `LETTER_STATUS_TRANSITIONS` (only SENT and SCHEDULED are), which is why the
    // soft-delete case above had to run while the letter was still a draft.
    const transition = await patch(`/correspondence/drafts/${draftLetterId}/status`, senderId).send(
      {
        status: 'READY_TO_SEND',
      }
    );
    expect(transition.status).toBe(200);
    expect(transition.body.status).toBe('READY_TO_SEND');

    const row = await indexRow(draftLetterId);
    expect(row!.searchText).toContain(normalizeForQuery('آماده ارسال'));
    expect(row!.searchText).not.toContain(normalizeForQuery('پیش‌نویس'));

    const found = await search('یادداشت بازنگری‌شده درباره تسویه با پیمانکار', senderId);
    expect(letterResults(found.body).map((result) => result.sourceId)).toEqual([draftLetterId]);
  });

  it('keeps ONE passage set per letter across every repeated lifecycle event, with no duplicates', async () => {
    // The tax letter has been created, edited, sent and searched many times above, and the draft has been
    // created, edited, transitioned twice, trashed and restored: every one of those events re-projects the
    // WHOLE passage set, so a cumulative write would show up here as growth.
    for (const letterId of [taxLetterId, draftLetterId, leaseLetterId, confidentialLetterId]) {
      const ids = (await indexRows(letterId)).map((row) => row.sourceId);

      expect(new Set(ids).size).toBe(ids.length);
      expect(ids.length).toBeGreaterThanOrEqual(1);

      // PHASE SEARCH-CORRESPONDENCE-12: the contiguity invariant is about the BODY family, so it is
      // asserted on the body family's ids rather than on a key into a list that now ALSO carries the
      // `#d` official-date row of every sent letter. Selecting by the PARSED kind is identity-based:
      // adding the fifth family could not have invalidated it, and a sixth cannot either.
      const bodyIds = (await indexRows(letterId))
        .map((row) => row.sourceId)
        .filter((id) => parseLetterPassageId(id)?.kind === 'BODY')
        .sort(
          (left, right) =>
            Number(left.slice(left.lastIndexOf('#') + 1)) -
            Number(right.slice(right.lastIndexOf('#') + 1))
        );

      bodyIds.forEach((id, index) => expect(id).toBe(`${letterId}#${index}`));
    }

    // The LONG letter really does span several passages, so the invariant above is not vacuous.
    expect(await projectionCount(leaseLetterId)).toBeGreaterThan(1);
  });

  it('never serializes the body, the participants, the send key or an internal identity token', async () => {
    const responses = await Promise.all([
      search('اظهارنامه مالیات بر ارزش افزوده', senderId, { limit: 50 }),
      search(taxLetterNumber, senderId),
      search('ارسال شده', senderId, { limit: 50 }),
      search(SUBJECT_CONFIDENTIAL, recipientId),
      search('مالیات', strangerId),
    ]);

    for (const res of responses) {
      const serialized = JSON.stringify(res.body);

      // NO FULL BODY AND NO EXCLUDED CONTENT. A SHORT, AUTHORIZED snippet excerpt is allowed by this
      // phase`s contract and is asserted separately; what must never appear is the body itself, its markup,
      // or content a reader cannot see.
      expect(serialized).not.toContain(BODY_TAX);
      expect(serialized).not.toContain('<p>');
      expect(serialized).not.toContain('</p>');
      expect(serialized).not.toContain(BODY_SCRIPT_PAYLOAD);
      expect(serialized).not.toContain(BODY_STYLE_PAYLOAD);
      expect(serialized).not.toContain(BODY_HIDDEN_PAYLOAD);
      expect(serialized).not.toContain(senderId);
      expect(serialized).not.toContain(recipientId);
      expect(serialized).not.toContain(managerAId);
      expect(serialized).not.toContain(managerBId);
      expect(serialized).not.toContain('sendKey');
      expect(serialized).not.toContain('lastSendError');
      expect(serialized).not.toContain(tenantAId);
      expect(serialized).not.toContain(tenantBId);
      expect(serialized).not.toContain('tenantId');
      // No identity token crosses the boundary in either direction.
      expect(serialized).not.toContain('resultIdentity');
      expect(serialized).not.toContain('person-account');
      expect(serialized).not.toContain('identity');
    }

    // The body content exists in the authoritative row, so the assertion above is about a value that
    // really is there — not about a string that could never have appeared anyway.
    const body = await corrDb.letter.findUnique({
      where: { id: taxLetterId },
      select: { bodyHtml: true },
    });
    expect(body?.bodyHtml).toContain(BODY_PHRASE_TAX);
  });

  /**
   * PHASE SEARCH-CORRESPONDENCE-2: SECURE FULL-TEXT BODY SEARCH, through the real endpoint.
   *
   * Each case below is the SAME query asked twice where it matters: once by somebody who may read the letter
   * and once by somebody who may not. A test that only proved the positive case would pass on an index that
   * answered everybody.
   */
  it('finds the letter by a phrase that exists ONLY inside its body', async () => {
    const asSender = await search(BODY_PHRASE_TAX, senderId);
    const asRecipient = await search(BODY_PHRASE_TAX, recipientId);

    for (const res of [asSender, asRecipient]) {
      expect(res.status).toBe(200);
      const results = letterResults(res.body);

      // ONE CARD, ONE LETTER. A hybrid query may also return semantically similar letters, so the assertion
      // is about the letter that MUST be there and about the shape of its card: exactly one card, the ENTITY
      // as `sourceId`, the entity route, and no passage id anywhere in the response.
      const cards = results.filter((result) => result.sourceId === taxLetterId);
      expect(cards).toHaveLength(1);
      expect(cards[0].navigation.href).toBe(`/admin/correspondence/${taxLetterId}`);
      expect(JSON.stringify(res.body)).not.toContain(`${taxLetterId}#`);
      expect(res.body.count).toBe(res.body.results.length);
    }
  });

  it('finds a phrase in the LAST paragraph of a long letter, which needs several passages', async () => {
    expect(await projectionCount(leaseLetterId)).toBeGreaterThan(1);

    // The phrase is in the FINAL paragraph, so a prefix-only index could not answer this.
    const res = await search(BODY_PHRASE_LATE, senderId);

    expect(letterResults(res.body).map((result) => result.sourceId)).toContain(leaseLetterId);
  });

  it('answers a body-only phrase for nobody outside the authoritative visibility policy', async () => {
    const stranger = await search(BODY_PHRASE_TAX, strangerId);
    const otherTenant = await search(BODY_PHRASE_TAX, foreignId);

    expect(letterResults(stranger.body).map((result) => result.sourceId)).not.toContain(
      taxLetterId
    );
    expect(letterResults(otherTenant.body).map((result) => result.sourceId)).not.toContain(
      taxLetterId
    );
    // A stranger holds nothing at all, so even the counts say nothing about it.
    expect(stranger.body.count).toBe(0);
    expect(stranger.body.sourceCounts.EXTERNAL ?? 0).toBe(0);
  });

  it('follows the domain rule for confidential body content: participant yes, manager without the grant no', async () => {
    const asRecipient = await search(BODY_PHRASE_CONFIDENTIAL, recipientId);
    expect(letterResults(asRecipient.body).map((result) => result.sourceId)).toContain(
      confidentialLetterId
    );

    // `managerB` holds `correspondence.manage` but NOT `correspondence.confidential.read` (withheld in
    // `beforeAll`), and is not a participant: the body of a محرمانه letter must stay invisible.
    const asManager = await search(BODY_PHRASE_CONFIDENTIAL, managerBId);
    expect(letterResults(asManager.body).map((result) => result.sourceId)).not.toContain(
      confidentialLetterId
    );

    // The SENDER is a participant and always sees their own letter.
    const asSender = await search(BODY_PHRASE_CONFIDENTIAL, managerAId);
    expect(letterResults(asSender.body).map((result) => result.sourceId)).toContain(
      confidentialLetterId
    );
  });

  it('replaces the searchable body when the body is edited, and keeps the metadata search working', async () => {
    const updated = await patch(`/correspondence/drafts/${draftLetterId}`, senderId).send({
      body: `<p>${BODY_PHRASE_DRAFT_NEW}</p>`,
    });
    expect(updated.status).toBe(200);

    const oldPhrase = await search(BODY_PHRASE_DRAFT_OLD, senderId);
    const newPhrase = await search(BODY_PHRASE_DRAFT_NEW, senderId);

    // THE INDEX ITSELF: the old phrase is gone from every passage, the new one is there. This is the
    // claim that matters, and it does not depend on the ranking arms.
    const indexed = (await indexRows(draftLetterId)).map((row) => row.searchText).join(' ');
    // One token unique to each version, in the form the normalizer stores: ZWNJ is stripped from the
    // indexed text, so the probe is the ZWNJ-free spelling.
    expect(indexed).not.toContain('نخست');
    expect(indexed).toContain('بازنگریشده');

    // ...and the old phrase no longer matches that letter LEXICALLY. The semantic arm may still return the
    // letter, because it is genuinely about the same subject, and collapsing that would misreport recall.
    expect(
      letterResults(oldPhrase.body)
        .filter((result) => result.sourceId === draftLetterId)
        .every((result) => result.matchedBy.lexical === false)
    ).toBe(true);
    expect(letterResults(newPhrase.body).map((result) => result.sourceId)).toContain(draftLetterId);

    // The SUBJECT was not touched, and it still finds the letter: a body edit neither drops nor corrupts it.
    const bySubject = await search(SUBJECT_DRAFT, senderId);
    expect(letterResults(bySubject.body).map((result) => result.sourceId)).toContain(draftLetterId);
  });

  it('hides a body phrase when the letter is trashed, and answers it again after restore', async () => {
    // A LETTER OF ITS OWN, so this case does not depend on the order of the lifecycle tests above.
    const phrase = 'بررسی نهایی درباره تمدید قرارداد پشتیبانی';
    const own = await createDraft(senderId, { body: `<p>${phrase}</p>` });

    expect(
      letterResults((await search(phrase, senderId)).body).map((result) => result.sourceId)
    ).toContain(own.id);

    const removed = await del(`/correspondence/drafts/${own.id}`, senderId);
    expect(removed.status).toBe(200);
    expect(await projectionCount(own.id)).toBe(0);

    // The AUTHORITATIVE state moved, and the phrase no longer answers for it.
    expect(
      letterResults((await search(phrase, senderId)).body).map((result) => result.sourceId)
    ).not.toContain(own.id);

    const trashItem = await core.trashItem.findFirst({
      where: { entityId: own.id, entityType: 'CORRESPONDENCE_DRAFT' },
      select: { id: true },
    });
    expect(trashItem).not.toBeNull();

    const restored = await post(`/trash/${trashItem!.id}/restore`, senderId).send({});
    expect(restored.status).toBe(200);

    expect(
      letterResults((await search(phrase, senderId)).body).map((result) => result.sourceId)
    ).toContain(own.id);
    expect(await projectionCount(own.id)).toBeGreaterThanOrEqual(1);
  });

  it('counts a letter that matched several passages exactly ONCE', async () => {
    // This sentence is in EVERY paragraph of the long body, so several passages match it.
    const res = await search('صورت‌جلسه هیئت مدیره برنامه عملیاتی', senderId, { limit: 20 });
    const results = letterResults(res.body);

    const leaseCards = results.filter((result) => result.sourceId === leaseLetterId);
    expect(leaseCards.map((card) => `${card.score}:${card.snippet}`)).toHaveLength(1);
    expect(res.body.count).toBe(res.body.results.length);
    // sourceCounts is keyed by SOURCE TYPE, so other external sources may add to it; the letters it counts
    // must not exceed the cards.
    expect(res.body.sourceCounts.EXTERNAL ?? 0).toBeGreaterThanOrEqual(results.length);
    // The entity id appears EXACTLY TWICE for one card - sourceId and the href that opens it - so a second
    // card, or a passage id, would show up here.
    const serialized = JSON.stringify(res.body);
    expect(serialized.split(leaseLetterId).length - 1).toBe(2);
    expect(serialized).not.toContain(`${leaseLetterId}#`);
  });

  it('never indexes content the extractor excludes, even for a row that was stored unsanitized', async () => {
    // A LEGACY ROW: written straight to the database, bypassing the sanitizer, so the markup the extractor has
    // to reject is really present in the column. This is the case the unit spec cannot cover end to end.
    const legacy = await corrDb.letter.create({
      data: {
        tenantId: tenantAId,
        subject: 'سابقه قدیمی درباره تجهیزات',
        bodyHtml:
          `<p>${BODY_PHRASE_LATE}</p>` +
          `<script>var x='${BODY_SCRIPT_PAYLOAD}';</script>` +
          `<div hidden="hidden">${BODY_HIDDEN_PAYLOAD}</div>`,
        senderId,
        status: 'DRAFT',
      },
    });
    createdLetterIds.push(legacy.id);

    await adapter.refresh(tenantAId, legacy.id);

    const rows = await indexRows(legacy.id);
    expect(rows.length).toBeGreaterThanOrEqual(1);

    const indexed = rows.map((row) => row.searchText).join(' \\n ');
    expect(indexed).not.toContain(BODY_SCRIPT_PAYLOAD.toLowerCase());
    expect(indexed).not.toContain(BODY_HIDDEN_PAYLOAD.toLowerCase());
    expect(indexed).not.toContain('var');
  });
  /**
   * PHASE SEARCH-CORRESPONDENCE-3: THE SECOND PASSAGE FAMILY — AUTHORIZED ATTACHMENT FILE NAMES.
   *
   * THE CLAIM, IN ONE SENTENCE. A letter becomes findable by the name of a file the CALLER may read on it;
   * never by the bytes of that file, and never by a name on a letter the caller may not read.
   *
   * TWO THINGS MAKE THIS A DIFFERENT PROBLEM FROM BODY SEARCH, and each is measured below:
   *   1. the passage id is derived from an ATTACHMENT'S ID rather than a position, so the family can be
   *      withdrawn exactly when a file is detached — and a stale row for a file that is gone has to be
   *      REFUSED rather than trusted;
   *   2. a letter can have several matching passages of both families at once, so the collapse-to-one-card
   *      property has to hold ACROSS the families, not only within one.
   *
   * The cases run in a deliberate ORDER: the twin-attachment letter is trashed and restored while both its
   * files exist, then one file is detached through the real route, then the other file's row is deleted
   * behind the module's back. Each step depends on the state the previous one left, so the order is part of
   * the fixture rather than an accident of declaration.
   */
  describe('attachment file-name passages', () => {
    it('pins its own ZWNJ fixture: the stored name carries a ZWNJ, the probe does not, and both normalize alike', () => {
      // A GUARD FOR THE FIXTURE ITSELF. If the ZWNJ ever fell out of the constant, the search case below
      // would still pass for the wrong reason — both sides would be the plain spelling — and the probe would
      // stop proving anything. Asserting the shape first makes that failure loud instead of silent.
      expect(ATTACH_ZWNJ_NAME).toContain(ZWNJ);
      expect(ATTACH_ZWNJ_QUERY).not.toContain(ZWNJ);

      // The probe's tokens are the stored name's tokens minus the one the extension contributes: ONE
      // normalizer, applied to a file name exactly as to a body, with punctuation split into tokens.
      const stored = normalizeForQuery(ATTACH_ZWNJ_NAME);
      expect(stored.startsWith(normalizeForQuery(ATTACH_ZWNJ_QUERY))).toBe(true);
      expect(stored).not.toContain(ZWNJ);
      expect(stored).toContain('1405');
    });

    it('projects ONE extra passage per attachment, carrying the file name and nothing from storage', async () => {
      const rows = await indexRows(attachedLetterId);
      const bodyRows = rows.filter((row) => parseLetterPassageId(row.sourceId)?.kind === 'BODY');
      const attachmentRows = rows.filter(
        (row) => parseLetterPassageId(row.sourceId)?.kind === 'ATTACHMENT'
      );

      // FOUR files, FOUR passages — one each — and the body family is untouched beside them.
      expect(attachmentRows.map((row) => row.sourceId).sort()).toEqual(
        [persianAttachmentId, latinAttachmentId, uploadedAttachmentId, zwnjAttachmentId]
          .map((attachmentId) => attachmentPassage(attachedLetterId, attachmentId))
          .sort()
      );
      // PHASE SEARCH-CORRESPONDENCE-12: this letter is SENT, so it also owns its `#d` row. The count
      // is expressed as the union of the PARSED families rather than as "body + 4", so it stays exact
      // while a further family can no longer invalidate it silently.
      const dateFamilyRows = rows.filter(
        (row) => parseLetterPassageId(row.sourceId)?.kind === 'DATE'
      );
      expect(dateFamilyRows).toHaveLength(1);
      expect(rows).toHaveLength(bodyRows.length + 4 + dateFamilyRows.length);

      // Every one of them is a real indexed row of this tenancy with a real vector, exactly like a body
      // passage: the second family is a second SET OF ROWS, not a second KIND of row.
      for (const row of attachmentRows) {
        expect(row.sourceType).toBe('EXTERNAL');
        expect(row.sourceKey).toBe(CORRESPONDENCE_LETTER_SEARCH_SOURCE_KEY);
        expect(row.tenantId).toBe(tenantAId);
        expect(row.hasEmbedding).toBe(true);
        expect(row.embeddedAt).toBeInstanceOf(Date);
      }

      // The name is stored in the platform's NORMAL form: punctuation became spaces, so every word of the
      // name is its own token — including the extension.
      const persianRow = await attachmentPassageRow(attachedLetterId, persianAttachmentId);
      expect(persianRow!.searchText).toContain(ATTACH_PERSIAN_WORD);
      expect(persianRow!.searchText).toContain('pdf');
      expect(persianRow!.searchText).not.toContain(ATTACH_PERSIAN_NAME);

      // NOTHING FROM STORAGE AND NOTHING FROM THE FILE'S BYTES. The object key is a server-side value that
      // must never reach the index, and the sentinel is content: it exists in the uploaded object and in no
      // passage of this letter.
      const everyPassage = rows.map((row) => row.searchText).join(' \n ');
      expect(everyPassage).not.toContain('correspondence/');
      expect(everyPassage).not.toContain(ATTACHMENT_INLINE_SENTINEL.toLowerCase());
      expect(everyPassage).not.toContain(uploadedStorageKeys[0]);
      expect(everyPassage).not.toContain(uploadedAttachmentId);
    });

    it('finds the parent letter by an attachment file name: whole, by one word, and without its extension', async () => {
      // THE WHOLE NAME, as a user pasting a file name would type it.
      const whole = await search(ATTACH_PERSIAN_NAME, senderId);
      expect(letterResults(whole.body).map((result) => result.sourceId)).toEqual([
        attachedLetterId,
      ]);
      // The CARD is composed from the LETTER, not from the passage: an attachment passage carries no title,
      // no number and no route, so the number appearing here is the entity's own metadata.
      expect(letterResults(whole.body)[0].title).toBe(
        `${attachedLetterNumber} — ${SUBJECT_ATTACH}`
      );

      // ONE WORD OF THE NAME, which occurs in no subject, body or other file name of this corpus — so the
      // passage that answered it can only have been this file's.
      const word = await search(ATTACH_PERSIAN_WORD, senderId);
      expect(letterResults(word.body).map((result) => result.sourceId)).toEqual([attachedLetterId]);

      // WITHOUT THE EXTENSION, because the extension is indexed as its own token rather than glued onto a
      // single long filename token.
      const withoutExtension = await search(ATTACH_PERSIAN_NAME.replace('.pdf', ''), senderId);
      expect(letterResults(withoutExtension.body).map((result) => result.sourceId)).toEqual([
        attachedLetterId,
      ]);

      // AND THE NAME THE TEST NEVER TOUCHED: the one `POST /correspondence/attachments` stored into MinIO.
      const uploaded = await search(ATTACH_UPLOAD_NAME, senderId);
      expect(letterResults(uploaded.body).map((result) => result.sourceId)).toEqual([
        attachedLetterId,
      ]);

      const uploadedWords = await search('support-contract', senderId);
      expect(letterResults(uploadedWords.body).map((result) => result.sourceId)).toEqual([
        attachedLetterId,
      ]);
    });

    it('normalizes a file name exactly as it normalizes a body: Persian digits and a ZWNJ both fold', async () => {
      const row = await attachmentPassageRow(attachedLetterId, zwnjAttachmentId);
      expect(row).not.toBeNull();

      // The STORED projection is the folded form: no ZWNJ survives, and ۱۴۰۵ is indexed as 1405.
      expect(row!.searchText).not.toContain(ZWNJ);
      expect(row!.searchText).toContain('1405');
      expect(row!.searchText).toContain('pdf');

      // The sloppy spelling in the query therefore finds the careful spelling in the name.
      const sloppy = await search(ATTACH_ZWNJ_QUERY, senderId);
      const sloppyResults = letterResults(sloppy.body);
      const zwnjHit = sloppyResults.find((result) => result.sourceId === attachedLetterId);

      // The folded query found the carefully spelled NAME — which is what this case is about.
      expect(zwnjHit).toBeDefined();
      expect(zwnjHit!.matchedBy.lexical).toBe(true);

      // PHASE SEARCH-CORRESPONDENCE-12: the previous form of this assertion ALSO claimed that no
      // other letter could appear. That stopped being true when Phase 11 began indexing a YEAR as a
      // passage of its own (`1405 ...`): a query that itself contains `1405` now has a SECOND, older
      // reason to reach other dated letters — the SEMANTIC arm, whose deterministic test embedding
      // collides numeric tokens. Rather than relax the case, the exclusivity claim is now made
      // precisely and remains falsifiable: no OTHER letter may match it lexically.
      for (const other of sloppyResults.filter((result) => result.sourceId !== attachedLetterId)) {
        expect(other.matchedBy.lexical).toBe(false);
      }
    });

    it('collapses a matching BODY and a matching FILE NAME into one card, counted once', async () => {
      // `maintenance` is in this letter's body AND in one of its file names: two matching passages of the
      // same letter. The INDEX really holds both — which is what makes "one card" a measurement of the
      // collapse rather than evidence that only one passage was ever written.
      const rows = await indexRows(attachedLetterId);
      const matching = rows.filter((row) => row.searchText.includes(ATTACH_SHARED_WORD));
      expect(matching.length).toBeGreaterThan(1);
      expect(new Set(matching.map((row) => parseLetterPassageId(row.sourceId)?.kind)).size).toBe(2);

      const res = await search(ATTACH_SHARED_WORD, senderId);
      const cards = letterResults(res.body).filter(
        (result) => result.sourceId === attachedLetterId
      );
      expect(cards).toHaveLength(1);
      expect(cards[0].navigation.href).toBe(`/admin/correspondence/${attachedLetterId}`);
      expect(res.body.count).toBe(res.body.results.length);

      // The entity id appears exactly twice for one card — `sourceId` and the href that opens it — so a
      // second card, or a passage id, would show up here.
      const serialized = JSON.stringify(res.body);
      expect(serialized.split(attachedLetterId).length - 1).toBe(2);
      expect(serialized).not.toContain(`${attachedLetterId}#`);
    });

    it('collapses TWO attachments of one letter that share a token into the same ONE card', async () => {
      const passages = (await indexRows(twinAttachedLetterId)).filter(
        (row) => parseLetterPassageId(row.sourceId)?.kind === 'ATTACHMENT'
      );
      expect(passages.map((row) => row.sourceId).sort()).toEqual(
        twinAttachmentIds.map((id) => attachmentPassage(twinAttachedLetterId, id)).sort()
      );
      expect(passages).toHaveLength(2);

      const res = await search(ATTACH_TWIN_WORD, senderId);
      const cards = letterResults(res.body).filter(
        (result) => result.sourceId === twinAttachedLetterId
      );
      expect(cards).toHaveLength(1);

      const serialized = JSON.stringify(res.body);
      expect(serialized.split(twinAttachedLetterId).length - 1).toBe(2);
      expect(serialized).not.toContain(`${twinAttachedLetterId}#`);
    });

    it('never indexes the BYTES of a file: content that exists only inside the object stays unsearchable', async () => {
      const res = await search(ATTACHMENT_INLINE_SENTINEL, senderId);
      expect(res.body.results).toEqual([]);

      // The bytes really are there, so the assertion above is about content that EXISTS and was still not
      // indexed — not about a string that could never have been written anyway.
      const uploadedRow = await corrDb.letterAttachment.findUniqueOrThrow({
        where: { id: uploadedAttachmentId },
        select: { size: true, mimeType: true, fileName: true },
      });
      expect(uploadedRow.mimeType).toBe('application/pdf');
      expect(uploadedRow.size).toBeGreaterThan(0);
      expect(uploadedRow.fileName).toBe(ATTACH_UPLOAD_NAME);

      // And the sentinel is in NO passage of ANY letter this suite projected, read straight from the index.
      const sentinelInIndex = await core.$queryRaw<Array<{ count: bigint }>>`
        SELECT count(*) AS "count" FROM "SearchDocument"
        WHERE "sourceKey" = ${CORRESPONDENCE_LETTER_SEARCH_SOURCE_KEY}
          AND "searchText" ILIKE ${`%${ATTACHMENT_INLINE_SENTINEL.toLowerCase()}%`}
      `;
      expect(Number(sentinelInIndex[0].count)).toBe(0);
    });

    it('keeps a file name inside its letter’s own visibility: a stranger gets nothing, and tenancies do not cross', async () => {
      // A same-tenant stranger holds no edge on the letter, so the name answers nothing at all: the adapter
      // re-reads the LETTER and refuses before the file name is ever considered.
      const stranger = await search(ATTACH_PERSIAN_WORD, strangerId);
      expect(stranger.body.results).toEqual([]);
      expect(stranger.body.count).toBe(0);
      expect(stranger.body.sourceCounts.EXTERNAL ?? 0).toBe(0);

      // THE SAME FILE NAME EXISTS ON TWO LETTERS IN TWO TENANCIES. A name is content, not a key, so each
      // caller reaches exactly their own and the other tenancy's letter appears in no field of the response.
      const mine = await search(ATTACH_PERSIAN_WORD, senderId);
      expect(letterResults(mine.body).map((result) => result.sourceId)).toEqual([attachedLetterId]);
      expect(JSON.stringify(mine.body)).not.toContain(foreignAttachedLetterId);

      const participant = await search(ATTACH_PERSIAN_WORD, recipientId);
      expect(letterResults(participant.body).map((result) => result.sourceId)).toEqual([
        attachedLetterId,
      ]);

      const theirs = await search(ATTACH_PERSIAN_WORD, foreignId);
      expect(letterResults(theirs.body).map((result) => result.sourceId)).toEqual([
        foreignAttachedLetterId,
      ]);
      expect(JSON.stringify(theirs.body)).not.toContain(attachedLetterId);

      const theirPeer = await search(ATTACH_PERSIAN_WORD, foreignPeerId);
      expect(letterResults(theirPeer.body).map((result) => result.sourceId)).toEqual([
        foreignAttachedLetterId,
      ]);

      // `correspondence.manage` is tenant-wide read of ORDINARY letters, and this file name rides the letter:
      // the manager reaches tenant A's and still not tenant B's.
      const manager = await search(ATTACH_PERSIAN_WORD, managerBId);
      expect(letterResults(manager.body).map((result) => result.sourceId)).toEqual([
        attachedLetterId,
      ]);
    });

    it('applies the letter’s own classification to a file name: participant yes, manager without the grant no', async () => {
      const author = await search(ATTACH_CONFIDENTIAL_WORD, managerAId);
      expect(letterResults(author.body).map((result) => result.sourceId)).toEqual([
        confidentialAttachedLetterId,
      ]);

      const participant = await search(ATTACH_CONFIDENTIAL_WORD, recipientId);
      expect(letterResults(participant.body).map((result) => result.sourceId)).toEqual([
        confidentialAttachedLetterId,
      ]);

      // `managerB` holds `correspondence.manage` but NOT `correspondence.confidential.read` (withheld in
      // `beforeAll`) and is not a participant: the محرمانه letter is not tenant-wide for them — and neither
      // is its file name.
      const manager = await search(ATTACH_CONFIDENTIAL_WORD, managerBId);
      expect(letterResults(manager.body)).toEqual([]);
      expect(manager.body.count).toBe(0);

      // As does the ordinary attached letter's own file name, which the same manager CAN read — the
      // asymmetric pair, in one assertion, is what makes the refusal above a decision rather than a default.
      const ordinary = await search(ATTACH_PERSIAN_WORD, managerBId);
      expect(letterResults(ordinary.body).map((result) => result.sourceId)).toEqual([
        attachedLetterId,
      ]);

      const stranger = await search(ATTACH_CONFIDENTIAL_WORD, strangerId);
      expect(stranger.body.results).toEqual([]);
    });

    it('hides a file name when the letter is trashed, and re-projects it on restore', async () => {
      // Both files are still attached here, so the withdrawal measured below is the whole family going with
      // the letter — body passages and attachment passages by the same rule, in one operation.
      const removed = await del(`/correspondence/drafts/${twinAttachedLetterId}`, senderId);
      expect(removed.status).toBe(200);
      expect(await projectionCount(twinAttachedLetterId)).toBe(0);

      const afterDelete = await search(ATTACH_TWIN_WORD, senderId);
      expect(letterResults(afterDelete.body)).toEqual([]);

      const trashItem = await core.trashItem.findFirst({
        where: { entityId: twinAttachedLetterId, entityType: 'CORRESPONDENCE_DRAFT' },
        select: { id: true },
      });
      expect(trashItem).not.toBeNull();

      // The REAL trash route, so the owning module's registered restore handler is what runs.
      const restored = await post(`/trash/${trashItem!.id}/restore`, senderId).send({});
      expect(restored.status).toBe(200);

      const afterRestore = await search(ATTACH_TWIN_WORD, senderId);
      expect(letterResults(afterRestore.body).map((result) => result.sourceId)).toEqual([
        twinAttachedLetterId,
      ]);
      expect(await projectionCount(twinAttachedLetterId)).toBeGreaterThan(0);
      expect(await attachmentPassageRow(twinAttachedLetterId, twinAttachmentIds[0])).not.toBeNull();
      expect(await attachmentPassageRow(twinAttachedLetterId, twinAttachmentIds[1])).not.toBeNull();
    });

    it('withdraws the passages of a detached file, and NOTHING ELSE', async () => {
      const [detachedId, remainingId] = twinAttachmentIds;
      const before = await projectionCount(twinAttachedLetterId);
      const beforeContent = (await indexRows(twinAttachedLetterId)).filter(
        (row) => parseLetterPassageId(row.sourceId)?.kind === 'CONTENT'
      );

      const detached = await del(`/correspondence/attachments/${detachedId}`, senderId);
      expect(detached.status).toBe(200);

      // The row is gone AND its passages are gone — the withdrawal runs AFTER the authoritative delete, from
      // the id the service still held, because the id is the only thing that can name the passages.
      expect(await corrDb.letterAttachment.findUnique({ where: { id: detachedId } })).toBeNull();
      expect(await attachmentPassageRow(twinAttachedLetterId, detachedId)).toBeNull();

      // The other file's passages, and every body passage, are untouched: one withdrawal is not a rebuild.
      expect(await attachmentPassageRow(twinAttachedLetterId, remainingId)).not.toBeNull();

      // PHASE SEARCH-CORRESPONDENCE-4: the detached file lost BOTH its families — one name passage and its
      // content windows — and nothing of the remaining file or the body went with it. The CSV twin is text, so
      // it carries exactly one content window; stating the arithmetic is what makes this a test rather than a
      // count that drifts with every phase.
      const goneContent = beforeContent.filter((row) =>
        row.sourceId.startsWith(`${twinAttachedLetterId}#c${detachedId}_`)
      );
      expect(goneContent).toHaveLength(1);
      expect(await projectionCount(twinAttachedLetterId)).toBe(before - 1 - goneContent.length);

      // The detached name no longer answers, while the token the twins SHARE still answers — through the file
      // that is still attached. Both probes are needed: the first could pass simply because the letter had
      // stopped matching at all.
      const gone = await search(ATTACH_TWIN_FIRST_WORD, senderId);
      expect(letterResults(gone.body).map((result) => result.sourceId)).not.toContain(
        twinAttachedLetterId
      );

      const stillThere = await search(ATTACH_TWIN_WORD, senderId);
      expect(letterResults(stillThere.body).map((result) => result.sourceId)).toEqual([
        twinAttachedLetterId,
      ]);
    });

    it('REFUSES a stale passage: the letter is visible and the file it names is gone', async () => {
      const staleId = twinAttachmentIds[1];

      // The row is deleted WITHOUT the module's own route, so no hook runs and the passage stays in the
      // index — exactly the state an aborted detach, a restored dump or a direct database edit leaves.
      await corrDb.letterAttachment.delete({ where: { id: staleId } });

      // The index row is still physically there: this case measures AUTHORIZATION, not withdrawal.
      expect(await attachmentPassageRow(twinAttachedLetterId, staleId)).not.toBeNull();

      // The caller can still read the LETTER — it is their own draft, and the platform's own predicates
      // return it for its subject.
      const bySubject = await search(SUBJECT_ATTACH, senderId);
      expect(letterResults(bySubject.body).map((result) => result.sourceId)).toContain(
        twinAttachedLetterId
      );

      // The stale passage, however, authorizes NOTHING: the adapter's second, attachment-row read finds no
      // file and refuses, so the candidate never becomes a result, a count or a snippet.
      const byStaleName = await search(ATTACH_TWIN_SECOND_WORD, senderId);
      expect(letterResults(byStaleName.body)).toEqual([]);
      expect(byStaleName.body.count).toBe(0);
      expect(JSON.stringify(byStaleName.body)).not.toContain(twinAttachedLetterId);
      // The response echoes the QUERY back by contract, so the occurrence count is what is pinned here: the
      // token appears exactly twice — `query` and `normalizedQuery` — and nowhere else. A snippet, a title or
      // a highlighted fragment carrying it would show up as a third occurrence.
      expect(JSON.stringify(byStaleName.body).split(ATTACH_TWIN_SECOND_WORD).length - 1).toBe(2);

      // A stale row is a REPORTED condition rather than a trusted one; the adapter can still be told to
      // withdraw the exact passage, which is how an operator repairs what reconciliation finds.
      await adapter.withdrawAttachmentPassages(twinAttachedLetterId, [staleId]);
      expect(await attachmentPassageRow(twinAttachedLetterId, staleId)).toBeNull();
    });

    it('authorizes NOTHING for an orphan passage: a planted row for a never-attached id leaks no signal', async () => {
      const ghostAttachmentId = randomUUID();
      const ghostPassageId = attachmentPassage(attachedLetterId, ghostAttachmentId);
      await plantPassageRow(
        ghostPassageId,
        tenantAId,
        `${ATTACH_ORPHAN_WORD} ${ATTACH_ORPHAN_WORD}`
      );

      try {
        // The candidate IS retrieved — lexically, from the planted row — and then authorized away, because
        // the adapter re-reads the attachment row and there is none. An index row is a CANDIDATE.
        const res = await search(ATTACH_ORPHAN_WORD, senderId);
        expect(res.body.results).toEqual([]);
        expect(res.body.count).toBe(0);
        expect(JSON.stringify(res.body)).not.toContain(attachedLetterId);
        expect(JSON.stringify(res.body)).not.toContain(ghostPassageId);

        // The letter is still perfectly reachable: only the passage about the missing file is dead.
        const reachable = await search(ATTACH_PERSIAN_WORD, senderId);
        expect(letterResults(reachable.body).map((result) => result.sourceId)).toEqual([
          attachedLetterId,
        ]);
      } finally {
        await core.$executeRaw`DELETE FROM "SearchDocument" WHERE "sourceId" = ${ghostPassageId}`;
      }
    });

    it('re-indexes idempotently: repeated refreshes and a real backfill write ONE passage per attachment', async () => {
      const before = (await indexRows(attachedLetterId)).map((row) => row.sourceId);
      expect(new Set(before).size).toBe(before.length);

      // THE SAME LETTER, INDEXED AGAIN AND AGAIN. Every one of these is a full re-projection, so a
      // cumulative writer would show up here as growth — the failure mode an attachment ID (rather than an
      // array ordinal) exists to prevent.
      for (let attempt = 0; attempt < 3; attempt += 1) {
        await adapter.refresh(tenantAId, attachedLetterId);
      }
      expect((await indexRows(attachedLetterId)).map((row) => row.sourceId).sort()).toEqual(
        [...before].sort()
      );

      // The operator's bulk path is the SAME mapper, so a real backfill over this tenancy writes the same
      // set and does not disturb the attachment family. `batchSize` is small on purpose: the keyset paging
      // is exercised rather than assumed.
      const backfill = await adapter.backfill({ tenantId: tenantAId, batchSize: 3 });
      expect(backfill.letters).toBeGreaterThan(3);
      expect(backfill.completed).toBe(true);
      expect(backfill.passages).toBeGreaterThan(backfill.letters);

      const after = (await indexRows(attachedLetterId)).map((row) => row.sourceId);
      expect(after.sort()).toEqual([...before].sort());
      expect(after.filter((id) => parseLetterPassageId(id)?.kind === 'ATTACHMENT')).toHaveLength(4);
    });

    it('never serializes a passage id, or a file name its caller may not read', async () => {
      // Asked by somebody who may read NONE of these letters: no file name, no letter id and no passage id
      // may appear anywhere in the response, in a count or in a source count.
      const refusals = await Promise.all([
        search(ATTACH_PERSIAN_WORD, strangerId),
        search(ATTACH_CONFIDENTIAL_WORD, strangerId),
        search(ATTACH_TWIN_WORD, strangerId),
        search(ATTACH_UPLOAD_NAME, strangerId),
      ]);

      for (const res of refusals) {
        const serialized = JSON.stringify(res.body);
        expect(res.body.results).toEqual([]);
        expect(serialized).not.toContain(attachedLetterId);
        expect(serialized).not.toContain(confidentialAttachedLetterId);
        expect(serialized).not.toContain(twinAttachedLetterId);
        expect(serialized).not.toContain(uploadedAttachmentId);
        expect(serialized).not.toContain(persianAttachmentId);
        // Not one passage id of either family, for any letter, and no storage path.
        expect(serialized).not.toContain('#a');
        expect(serialized).not.toContain('correspondence/');
      }

      // And for a caller who CAN read the letter the payload says WHICH LETTER and nothing about how the
      // letter is stored: the file name is index-side text, never a response field.
      const allowed = await search(ATTACH_PERSIAN_WORD, senderId);
      const serialized = JSON.stringify(allowed.body);
      expect(serialized).toContain(attachedLetterId);
      expect(serialized).not.toContain(uploadedStorageKeys[0]);
      expect(serialized).not.toContain(uploadedAttachmentId);
      expect(serialized).not.toContain('#a');
      expect(serialized).not.toContain(ATTACHMENT_INLINE_SENTINEL);
      expect(allowed.body.count).toBe(allowed.body.results.length);
    });
  });
  /* =========================================================================================================
   * PHASE SEARCH-CORRESPONDENCE-4: ATTACHMENT CONTENT, THROUGH THE REAL PRODUCTION PATH
   *
   * The fixtures here are uploaded through the module's OWN route into the REAL MinIO configured by `.env.e2e`,
   * then extracted by the REAL parser, projected by the REAL lifecycle hook and retrieved by the REAL
   * `GET /search`. Nothing in this block mocks a parser, a repository, a normalizer or an authorization rule.
   *
   * THE TWO TOKENS ARE THE WHOLE TEST. `QWMZ7` appears in the FIRST line of a plain-text attachment and `XZQV9`
   * in the LAST line of the same file — in no subject, no body, no category and no file name. A query for either
   * may therefore only succeed if the file's own bytes were read, decoded and indexed COMPLETELY.
   * ====================================================================================================== */
  describe('attachment content passages (real extraction, real storage, real search)', () => {
    /** A token that exists only inside the uploaded file, in its FIRST line. */
    const CONTENT_TOKEN_HEAD = 'QWMZ7';
    /** A token that exists only inside the uploaded file, in its LAST line. */
    const CONTENT_TOKEN_LATE = 'XZQV9';
    /** A token inside the BINARY payload that is labelled as text and must never become searchable. */
    const CONTENT_TOKEN_BINARY = 'BNRY4';

    /** The file name the route will store (ASCII, so the module's own `safeFileName` leaves it intact). */
    const CONTENT_FILE = 'warehouse-audit.txt';
    /** A file DECLARED as text whose bytes are not text at all — the boundary this phase must hold. */
    const BINARY_AS_TEXT_FILE = 'binary-labelled.txt';
    /** A PDF: accepted by the route, deliberately NOT extractable by this phase. */
    const PDF_NAME = 'scanned-report.pdf';
    /** A confidential letter's text file, with a token that appears nowhere else. */
    const CONFIDENTIAL_CONTENT_FILE = 'confidential-notes.txt';
    const CONTENT_TOKEN_CONFIDENTIAL = 'CNFD3';

    /**
     * A document long enough to need SEVERAL windows, whose last line carries the late token.
     *
     * 120 realistic rows of an administrative record, so the extraction necessarily produces more than one
     * passage and the late token can only be found if coverage is COMPLETE rather than a prefix.
     */
    const LONG_TEXT =
      `${CONTENT_TOKEN_HEAD} صورتجلسه انبار مرکزی درباره بازسازی قفسه‌ها\n` +
      Array.from(
        { length: 120 },
        (_, index) => `ردیف ${index + 1}: شمارش موجودی انبار شعبه ${index + 1} و ثبت مغایرت`
      ).join('\n') +
      `\n${CONTENT_TOKEN_LATE} بند پایانی درباره تجهیزات ایمنی آزمایشگاه`;

    /** The binary payload: an ASCII magic header and then NUL bytes, wearing a `text/plain` label. */
    const BINARY_AS_TEXT = Buffer.concat([
      Buffer.from(`${CONTENT_TOKEN_BINARY} GIF89a`, 'utf8'),
      Buffer.alloc(512, 0x00),
    ]);

    let contentLetterId: string;
    let contentAttachmentId: string;
    let contentStorageKey: string;
    let binaryAttachmentId: string;
    let binaryLetterId: string;
    let pdfAttachmentId: string;
    let pdfLetterId: string;
    let confidentialContentLetterId: string;
    let draftWithContentId: string;
    let detachedContentAttachmentId: string;

    /** Uploads one file through the module's REAL route, and remembers its key for teardown. */
    const uploadFile = async (
      letterId: string,
      callerId: string,
      fileName: string,
      bytes: Buffer,
      contentType: string
    ) => {
      const response = await post('/correspondence/attachments', callerId)
        .field('letterId', letterId)
        .attach('file', bytes, { filename: fileName, contentType });

      expect(response.status).toBe(201);

      uploadedStorageKeys.push(
        (
          await corrDb.letterAttachment.findUniqueOrThrow({
            where: { id: response.body.id },
            select: { storageKey: true },
          })
        ).storageKey
      );

      return { id: response.body.id as string, fileName: response.body.fileName as string };
    };

    /** Sends a draft that already carries attachments, so the send hook re-projects it. */
    const sendWithRecipient = async (letterId: string, callerId: string, key: string) => {
      const recipients = await patch(`/correspondence/drafts/${letterId}`, callerId).send({
        recipientIds: [recipientId],
      });
      expect(recipients.status).toBe(200);

      const sent = await sendDraft(callerId, letterId, `corr-content-${runId}-${key}`);
      expect(sent.status).toBe(200);

      return sent.body.letterNumber as string;
    };
    beforeAll(async () => {
      /*
       * THE DELIVERABLE LETTER: one plain-text file carrying both tokens, uploaded to a draft and sent through
       * the module's own routes. The upload hook projects the content family; the send hook re-projects the
       * whole letter, which is exactly the lifecycle this phase had to integrate with.
       */
      const draft = await createDraft(senderId, {
        subject: SUBJECT_ATTACH,
        category: 'مکاتبات اداری',
      });
      contentLetterId = draft.id;
      createdLetterIds.push(contentLetterId);

      const uploaded = await uploadFile(
        contentLetterId,
        senderId,
        CONTENT_FILE,
        Buffer.from(LONG_TEXT, 'utf8'),
        'text/plain'
      );
      contentAttachmentId = uploaded.id;
      contentStorageKey = (
        await corrDb.letterAttachment.findUniqueOrThrow({
          where: { id: contentAttachmentId },
          select: { storageKey: true },
        })
      ).storageKey;

      await sendWithRecipient(contentLetterId, senderId, 'content');

      /*
       * THE BOUNDARY LETTERS. Two files whose NAME a caller can see and whose CONTENT no reader of this phase
       * can reach: a `text/plain` label over a binary payload (accepted by the route, refused by the extractor),
       * and a PDF (accepted by the route, not a format this phase reads at all). Both keep their name passage.
       */
      const binaryDraft = await createDraft(senderId, {
        subject: SUBJECT_LEASE,
        category: 'مکاتبات اداری',
      });
      binaryLetterId = binaryDraft.id;
      createdLetterIds.push(binaryLetterId);
      binaryAttachmentId = (
        await uploadFile(
          binaryLetterId,
          senderId,
          BINARY_AS_TEXT_FILE,
          BINARY_AS_TEXT,
          'text/plain'
        )
      ).id;
      await sendWithRecipient(binaryLetterId, senderId, 'binary');

      const pdfDraft = await createDraft(senderId, { subject: SUBJECT_DRAFT, category: 'یادداشت' });
      pdfLetterId = pdfDraft.id;
      createdLetterIds.push(pdfLetterId);
      pdfAttachmentId = (
        await uploadFile(
          pdfDraft.id,
          senderId,
          PDF_NAME,
          Buffer.from('%PDF-1.7\n%\u00e2\u00e3\u00cf\u00d3\n', 'latin1'),
          'application/pdf'
        )
      ).id;
      await sendWithRecipient(pdfLetterId, senderId, 'pdf');

      // A CONFIDENTIAL letter carrying extractable text: the classification case, on the content family.
      const confidentialDraft = await createDraft(managerAId, {
        subject: `${SUBJECT_ATTACH} محرمانه`,
        classification: 'CONFIDENTIAL',
        category: 'مکاتبات اداری',
      });
      confidentialContentLetterId = confidentialDraft.id;
      createdLetterIds.push(confidentialContentLetterId);
      await uploadFile(
        confidentialContentLetterId,
        managerAId,
        CONFIDENTIAL_CONTENT_FILE,
        Buffer.from(`${CONTENT_TOKEN_CONFIDENTIAL} یادداشت محرمانه درباره پرونده مالیاتی`, 'utf8'),
        'text/plain'
      );
      await sendWithRecipient(confidentialContentLetterId, managerAId, 'conf-content');

      // A DRAFT that keeps a text file, so the DETACH path can be exercised on a still-editable letter.
      const detachDraft = await createDraft(senderId, {
        subject: SUBJECT_ATTACH,
        category: 'مکاتبات اداری',
      });
      draftWithContentId = detachDraft.id;
      createdLetterIds.push(draftWithContentId);
      detachedContentAttachmentId = (
        await uploadFile(
          draftWithContentId,
          senderId,
          'detach-me.txt',
          Buffer.from(`${CONTENT_TOKEN_HEAD} متن قابل حذف درباره انبار`, 'utf8'),
          'text/plain'
        )
      ).id;
    });
    it('extracts the file through the production path and indexes its OWN text, never its bytes', async () => {
      const rows = await indexRows(contentLetterId);
      const content = rows.filter((row) => parseLetterPassageId(row.sourceId)?.kind === 'CONTENT');

      // THE WHOLE DOCUMENT IS COVERED: several windows, contiguous from 0.
      expect(content.length).toBeGreaterThan(1);
      expect(content.length).toBeLessThanOrEqual(40);

      const indices = content.map((row) => {
        const parsed = parseLetterPassageId(row.sourceId);
        return parsed?.kind === 'CONTENT' ? parsed.chunkIndex : -1;
      });
      expect(indices.sort((a, b) => a - b)).toEqual(
        Array.from({ length: content.length }, (_, index) => index)
      );

      const text = content.map((row) => row.searchText).join('\n');
      // THE FILE'S OWN WORDS — including the phrase in the LAST window.
      expect(text).toContain(CONTENT_TOKEN_HEAD.toLowerCase());
      expect(text).toContain(CONTENT_TOKEN_LATE.toLowerCase());

      // AND NOTHING ABOUT HOW IT IS STORED: no object path, no file name repeated into the content family.
      for (const row of content) {
        expect(row.searchText).not.toContain('correspondence/');
        expect(row.searchText).not.toContain(CONTENT_FILE);
      }

      // Every content row is tenant-scoped and carries a real vector, like every other projection row.
      for (const row of content) {
        expect(row.tenantId).toBe(tenantAId);
        expect(row.hasEmbedding).toBe(true);
      }
    });

    it('finds the parent letter by a phrase that exists ONLY inside the file', async () => {
      // Neither token appears in the subject, the category, the body or the file name — so a successful
      // retrieval cannot be anything but the extractor's work.
      expect(CONTENT_FILE).not.toContain(CONTENT_TOKEN_HEAD);
      expect(SUBJECT_ATTACH).not.toContain(CONTENT_TOKEN_HEAD);

      for (const caller of [senderId, recipientId]) {
        const res = await search(CONTENT_TOKEN_HEAD, caller);

        expect(res.status).toBe(200);
        expect(letterResults(res.body).map((result) => result.sourceId)).toContain(contentLetterId);
      }
    });

    it('finds a phrase from the LAST window, which is what proves coverage is COMPLETE', async () => {
      const res = await search(CONTENT_TOKEN_LATE, senderId);

      expect(letterResults(res.body).map((result) => result.sourceId)).toEqual([contentLetterId]);
      // And the card is the LETTER, on the letter's own route — never an attachment page.
      const result = letterResults(res.body)[0] as unknown as {
        sourceKey: string;
        navigation: { href: string };
      };
      expect(result.sourceKey).toBe(CORRESPONDENCE_LETTER_SEARCH_SOURCE_KEY);
      expect(result.navigation.href).toBe(`/admin/correspondence/${contentLetterId}`);
    });

    it('collapses a match on the body, the file name AND the file content into ONE card, counted once', async () => {
      const res = await search('انبار', senderId);
      const hits = letterResults(res.body).filter((result) => result.sourceId === contentLetterId);

      expect(hits).toHaveLength(1);
      expect(res.body.count).toBe(res.body.results.length);
    });
    it('never lets a caller who cannot read the letter discover it through file content', async () => {
      // A same-tenant stranger and another tenancy: neither may read this letter at all.
      for (const caller of [strangerId, foreignId]) {
        const res = await search(CONTENT_TOKEN_HEAD, caller);

        expect(res.body.results).toEqual([]);
        expect(res.body.count).toBe(0);

        const serialized = JSON.stringify(res.body);
        expect(serialized).not.toContain(contentLetterId);
        expect(serialized).not.toContain('#c');
        expect(serialized).not.toContain('correspondence/');
      }
    });

    it('applies the letter classification to content: a manager without the grant finds nothing', async () => {
      // managerB holds `correspondence.manage` (tenant-wide ORDINARY letters) but not the confidential grant,
      // and is not a participant of this letter.
      const participant = await search(CONTENT_TOKEN_CONFIDENTIAL, recipientId);
      expect(letterResults(participant.body).map((result) => result.sourceId)).toEqual([
        confidentialContentLetterId,
      ]);

      const manager = await search(CONTENT_TOKEN_CONFIDENTIAL, managerBId);
      expect(manager.body.results).toEqual([]);
    });

    it('THE BOUNDARY: a visible file name never makes unreadable CONTENT discoverable', async () => {
      // Both files are attached to letters this caller reads, and both NAMES are searchable — the previous
      // phase's family, working exactly as before.
      const binaryName = await search('binary-labelled', senderId);
      expect(letterResults(binaryName.body).map((result) => result.sourceId)).toEqual([
        binaryLetterId,
      ]);

      const pdfName = await search('scanned-report', senderId);
      expect(letterResults(pdfName.body).map((result) => result.sourceId)).toEqual([pdfLetterId]);

      // ...and the TEXT INSIDE those files is invisible, because no content passage exists for either.
      for (const token of [CONTENT_TOKEN_BINARY, 'PDF-1.7']) {
        const res = await search(token, senderId);
        const ids = letterResults(res.body).map((result) => result.sourceId);
        expect(ids).not.toContain(binaryLetterId);
        expect(ids).not.toContain(pdfLetterId);
      }

      // The rows are ABSENT, not merely unauthorized — the stronger statement: there is nothing for a future
      // authorization bug to authorize.
      for (const [parent, attachmentId] of [
        [binaryLetterId, binaryAttachmentId],
        [pdfLetterId, pdfAttachmentId],
      ] as const) {
        const contentRows = (await indexRows(parent)).filter(
          (row) => parseLetterPassageId(row.sourceId)?.kind === 'CONTENT'
        );
        expect(contentRows).toHaveLength(0);
        // ...while the NAME passage of that same file is right there.
        expect((await indexRows(parent)).map((row) => row.sourceId)).toContain(
          letterAttachmentPassageId(parent, attachmentId)
        );
      }
    });
    it('FINDS a Persian phrase and a Persian number from the LAST PAGE of a real PDF, and refuses a scan', async () => {
      /*
       * PHASE SEARCH-CORRESPONDENCE-5: THE HEADLINE ACCEPTANCE, THROUGH THE PRODUCTION PATH.
       *
       * The PDF is built by the same fixture writer the unit specs use, uploaded through the module's OWN route into
       * the REAL MinIO, extracted by the REAL parser in its worker thread, projected by the REAL lifecycle hook, and
       * retrieved by the REAL `GET /search`. `PDFL8N` appears on the LAST page of a three-page document and in no
       * subject, body, category or file name — so finding it is only possible if the file's own bytes were parsed
       * COMPLETELY, past the first page.
       *
       * PHASE SEARCH-CORRESPONDENCE-5A adds the two probes the acceptance actually names: a PERSIAN phrase on that
       * same last page, and a PERSIAN-DIGIT run beside it.
       *
       *   * `PDF_LAST_PAGE_PHRASE` is the Persian sentence fragment. Words are in the third page's text and nowhere
       *     else — not in the subject, not in the body, not in the file name.
       *   * `PDF_LAST_PAGE_NUMBER` is the digit probe. It is searchable only if the run survived the WHOLE chain in
       *     its own order: content stream -> parser -> passage plan -> normalized search text. The phase-5 fixture
       *     writer used to reverse Persian digits before writing them, which is exactly what this now pins.
       *
       * The scan is the negative half: a real PDF whose page carries an image and no text. Its NAME is searchable
       * (the previous phase's family, unchanged), its content contributes NOTHING, and no CONTENT row exists for it —
       * the stronger statement, because there is nothing for a future authorization bug to authorize.
       */
      const pdfToken = 'PDFL8N';
      /** Persian text that exists ONLY on page three of this PDF. */
      const PDF_LAST_PAGE_PHRASE = 'مصوبه بازبینی قفسه‌سازی';
      /** Persian digits on the same page; `normalizeForQuery` folds them to ASCII, so both spellings are probes. */
      const PDF_LAST_PAGE_NUMBER = '۷۴۳۲۹';
      const PDF_LAST_PAGE_NUMBER_FOLDED = '74329';
      /** The same run with its digits reversed — what a broken chain would have left in the index. */
      const PDF_LAST_PAGE_NUMBER_REVERSED = '92347';

      const textDraft = await createDraft(senderId, {
        subject: `${SUBJECT_ATTACH} — صورتجلسه`,
        category: 'مکاتبات اداری',
      });
      createdLetterIds.push(textDraft.id);

      await uploadFile(
        textDraft.id,
        senderId,
        'minute-with-text-layer.pdf',
        buildTextPdf([
          ['کاربرگ نخست PDFH4K'],
          ['صفحه دوم گزارش'],
          [`پایان گزارش ${pdfToken} ${PDF_LAST_PAGE_PHRASE} شماره ${PDF_LAST_PAGE_NUMBER}`],
        ]),
        'application/pdf'
      );
      await sendWithRecipient(textDraft.id, senderId, 'pdf-text-layer');

      const scannedDraft = await createDraft(senderId, {
        subject: `${SUBJECT_ATTACH} — تصویر`,
        category: 'مکاتبات اداری',
      });
      createdLetterIds.push(scannedDraft.id);

      const scanned = await uploadFile(
        scannedDraft.id,
        senderId,
        'image-only-scan.pdf',
        buildImageOnlyPdf(2),
        'application/pdf'
      );
      await sendWithRecipient(scannedDraft.id, senderId, 'pdf-scan');

      // THE LAST PAGE IS REACHABLE BY THE REAL ENDPOINT — by the Latin token, by the Persian phrase and by the
      // Persian number. Three independent probes of one page, so no single lucky match can carry the test.
      for (const query of [
        pdfToken,
        PDF_LAST_PAGE_PHRASE,
        PDF_LAST_PAGE_NUMBER,
        PDF_LAST_PAGE_NUMBER_FOLDED,
      ]) {
        const found = await search(query, senderId);

        expect(found.status).toBe(200);
        expect(letterResults(found.body).map((result) => result.sourceId)).toContain(textDraft.id);
      }

      // AND THE CONTENT FAMILY EXISTS FOR IT, while the scan has none at all.
      const textRows = (await indexRows(textDraft.id)).filter(
        (row) => parseLetterPassageId(row.sourceId)?.kind === 'CONTENT'
      );
      expect(textRows.length).toBeGreaterThan(0);

      /*
       * THE INDEXED BYTES THEMSELVES, read back from the real `SearchDocument` rows — not just the retrieval result.
       *
       * The Persian phrase is present in the NORMALIZED form the query pipeline produces, and the digit run is
       * present in its OWN order (folded to ASCII) and NOT in the reversed order a visual/logical slip would leave
       * behind. This is the assertion that would have caught the phase-5 fixture bug at the acceptance level.
       */
      const indexed = textRows.map((row) => row.searchText).join('\n');
      expect(indexed).toContain(normalizeForQuery(PDF_LAST_PAGE_PHRASE));
      expect(indexed).toContain(PDF_LAST_PAGE_NUMBER_FOLDED);
      expect(indexed).not.toContain(PDF_LAST_PAGE_NUMBER_REVERSED);

      const scanRows = (await indexRows(scannedDraft.id)).filter(
        (row) => parseLetterPassageId(row.sourceId)?.kind === 'CONTENT'
      );
      expect(scanRows).toHaveLength(0);

      // THE SCAN IS STILL FINDABLE BY ITS NAME — the feature that must not regress.
      const scanByName = await search('image-only-scan', senderId);
      expect(letterResults(scanByName.body).map((result) => result.sourceId)).toEqual([
        scannedDraft.id,
      ]);
      expect((await indexRows(scannedDraft.id)).map((row) => row.sourceId)).toContain(
        letterAttachmentPassageId(scannedDraft.id, scanned.id)
      );
    });

    it('FINDS a token from the LAST CELL of the LAST TABLE of a real DOCX, and never the hidden ones', async () => {
      /*
       * PHASE SEARCH-CORRESPONDENCE-6: THE HEADLINE ACCEPTANCE, THROUGH THE PRODUCTION PATH.
       *
       * The `.docx` is built by the same fixture writer the unit specs use, uploaded through the module's OWN route into
       * the REAL MinIO, extracted by the REAL package and XML readers in a worker thread, projected by the REAL lifecycle
       * hook, and retrieved by the REAL `GET /search`. `DOCX_SENTINELS.LAST_TABLE_CELL` sits in the LAST CELL of the LAST
       * ROW of a NESTED table at the END of the document, and appears in no subject, body, category or file name — so
       * finding it is only possible if the package was opened, the main part resolved from its relationship, and the
       * document walked COMPLETELY, through two tables and into the last cell of the second one.
       *
       * THE NEGATIVES ARE THE OTHER HALF OF THE ACCEPTANCE, and they are all in the SAME file: a hidden run, a hidden
       * paragraph, a tracked deletion, a comment anchor, a field instruction, a text box, and — in the package itself — a
       * header, a footnote, an embedded object and a hyperlink whose TARGET is a URL. Every one of those exists with its
       * text in the bytes that were uploaded. None may appear in the index, because none is text a reader of the letter
       * can see, and because a retracted or internal sentence that becomes findable is the failure this phase's whole
       * partition exists to prevent.
       */
      const docxDraft = await createDraft(senderId, {
        subject: `${SUBJECT_ATTACH} — پیوست جدولدار`,
        category: 'مکاتبات اداری',
      });
      createdLetterIds.push(docxDraft.id);

      const uploaded = await uploadFile(
        docxDraft.id,
        senderId,
        'letter-with-nested-table.docx',
        buildCanonicalDocx(),
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
      );
      await sendWithRecipient(docxDraft.id, senderId, 'docx-table');

      // THE LAST CELL OF THE LAST TABLE IS REACHABLE BY THE REAL ENDPOINT.
      const found = await search(DOCX_SENTINELS.LAST_TABLE_CELL, senderId);
      expect(found.status).toBe(200);
      expect(letterResults(found.body).map((result) => result.sourceId)).toContain(docxDraft.id);

      // AND SO IS THE PARAGRAPH AT THE TOP OF THE LETTER, so the walk covered the whole document rather than its tail.
      const opening = await search(DOCX_SENTINELS.BODY, senderId);
      expect(letterResults(opening.body).map((result) => result.sourceId)).toContain(docxDraft.id);

      // THE CONTENT FAMILY EXISTS FOR IT.
      const contentRows = (await indexRows(docxDraft.id)).filter(
        (row) => parseLetterPassageId(row.sourceId)?.kind === 'CONTENT'
      );
      expect(contentRows.length).toBeGreaterThan(0);

      // NOTHING THE READER CANNOT SEE IS IN THE INDEXED BYTES, read back from the real `SearchDocument` rows.
      //
      // BOTH SIDES OF EVERY COMPARISON ARE NORMALIZED. The projection stores the text the SEARCH pipeline will match
      // against — lower-cased, Persian digits folded — so comparing a raw sentinel against it would fail for the
      // positive case and, worse, would make every negative case pass vacuously. `normalizeForQuery` is the same
      // function the query path uses, which is what makes these assertions statements about what a user would find.
      const indexed = contentRows.map((row) => row.searchText).join('\n');
      expect(indexed).toContain(normalizeForQuery(DOCX_SENTINELS.LAST_TABLE_CELL));

      for (const hidden of [
        DOCX_SENTINELS.HIDDEN_RUN,
        DOCX_SENTINELS.HIDDEN_PARAGRAPH,
        DOCX_SENTINELS.DELETED_REVISION,
        DOCX_SENTINELS.COMMENT,
        DOCX_SENTINELS.FIELD_INSTRUCTION,
        DOCX_SENTINELS.TEXT_BOX,
        DOCX_SENTINELS.HEADER,
        DOCX_SENTINELS.FOOTNOTE,
        DOCX_SENTINELS.EMBEDDED,
        DOCX_SENTINELS.HYPERLINK_TARGET,
      ]) {
        const normalizedHidden = normalizeForQuery(hidden);

        // The guard against a vacuous pass: the token is long enough to be distinctive and its normalized form is not
        // empty, so a `toContain` with the SAME input would be a real test — which is what makes the `not` meaningful.
        expect(normalizedHidden.length).toBeGreaterThan(8);
        expect(indexed).not.toContain(normalizedHidden);
      }

      // AND THE SEARCH ENDPOINT AGREES — a query for a hidden token finds no letter at all, not even this one.
      for (const hidden of [
        DOCX_SENTINELS.HIDDEN_RUN,
        DOCX_SENTINELS.DELETED_REVISION,
        DOCX_SENTINELS.COMMENT,
        DOCX_SENTINELS.FIELD_INSTRUCTION,
      ]) {
        const hiddenSearch = await search(hidden, senderId);

        expect(hiddenSearch.status).toBe(200);
        expect(letterResults(hiddenSearch.body).map((result) => result.sourceId)).not.toContain(
          docxDraft.id
        );
      }

      // THE NAME PASSAGE STILL EXISTS, so the file is findable by its own name — the feature that must not regress.
      expect((await indexRows(docxDraft.id)).map((row) => row.sourceId)).toContain(
        letterAttachmentPassageId(docxDraft.id, uploaded.id)
      );
    }, 120_000);

    it('refuses a macro-enabled DOCX package by name, and still indexes the file name', async () => {
      // THE POLICY HALF OF THE ACCEPTANCE. The route accepts the type; the package declares a VBA project; the phase
      // refuses it (`docx_macro_enabled`), mints NO content passage — the stronger statement, because there is nothing
      // for a future authorization bug to authorize — and leaves the name passage exactly as it was.
      const macroDraft = await createDraft(senderId, {
        subject: `${SUBJECT_ATTACH} — ماکرو`,
        category: 'مکاتبات اداری',
      });
      createdLetterIds.push(macroDraft.id);

      const uploaded = await uploadFile(
        macroDraft.id,
        senderId,
        'macro-enabled-policy-probe.docx',
        buildCanonicalDocx({
          extraParts: [{ name: 'word/vbaProject.bin', data: Buffer.from('macro', 'utf8') }],
        }),
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
      );
      await sendWithRecipient(macroDraft.id, senderId, 'docx-macro');

      const macroContentRows = (await indexRows(macroDraft.id)).filter(
        (row) => parseLetterPassageId(row.sourceId)?.kind === 'CONTENT'
      );
      expect(macroContentRows).toHaveLength(0);

      // The token in its last cell is therefore nowhere in the index.
      const lastCell = await search(DOCX_SENTINELS.LAST_TABLE_CELL, senderId);
      expect(letterResults(lastCell.body).map((result) => result.sourceId)).not.toContain(
        macroDraft.id
      );

      // The NAME is still indexed, exactly as before this phase.
      const byName = await search('macro-enabled-policy-probe', senderId);
      expect(letterResults(byName.body).map((result) => result.sourceId)).toEqual([macroDraft.id]);
      expect((await indexRows(macroDraft.id)).map((row) => row.sourceId)).toContain(
        letterAttachmentPassageId(macroDraft.id, uploaded.id)
      );
    }, 120_000);

    it('FINDS a token from the LAST VISIBLE SHEET of a real XLSX, and never the hidden or chart ones', async () => {
      /*
       * PHASE SEARCH-CORRESPONDENCE-8: THE HEADLINE ACCEPTANCE, THROUGH THE PRODUCTION PATH.
       *
       * The `.xlsx` is built by the same fixture writer the unit specs use, uploaded through the module's OWN route into
       * the REAL MinIO, extracted by the REAL workbook reader in a worker thread, projected by the REAL lifecycle hook,
       * and retrieved by the REAL `GET /search`. `XLSX_SENTINELS.SHARED_FIRST` is a SHARED-STRING cell on the first
       * sheet — text that exists nowhere in the worksheet part at all — and `XLSX_SENTINELS.LAST_CELL` sits on the LAST
       * VISIBLE sheet, which is the second one. Neither appears in any subject, body, category or file name, so finding
       * either is only possible if the package was opened, the workbook resolved from its relationship, the shared-string
       * table read THROUGH A SECOND RELATIONSHIP, and both visible sheets walked in workbook order.
       *
       * THE NEGATIVES ARE THE OTHER HALF, and all three are in the SAME file: a HIDDEN sheet with its own cell, a chart
       * part whose text is a value, and a phonetic hint written alongside a shared string. Every one of those exists with
       * its text in the bytes that were uploaded, and none may appear in the index — a hidden tab is where a workbook
       * keeps its scratch columns and its drafts, and indexing them would put values into Search that the author did not
       * send.
       */
      const xlsxDraft = await createDraft(senderId, {
        subject: `${SUBJECT_ATTACH} — پیوست صفحه‌گسترده`,
        category: 'مکاتبات اداری',
      });
      createdLetterIds.push(xlsxDraft.id);

      const uploaded = await uploadFile(
        xlsxDraft.id,
        senderId,
        'letter-with-sheets.xlsx',
        buildCanonicalXlsx(),
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      );
      await sendWithRecipient(xlsxDraft.id, senderId, 'xlsx-sheets');

      // A SHARED-STRING CELL IS REACHABLE, which is the cell type that needs the second relationship resolved.
      const sharedFound = await search(XLSX_SENTINELS.SHARED_FIRST, senderId);
      expect(sharedFound.status).toBe(200);
      expect(letterResults(sharedFound.body).map((result) => result.sourceId)).toContain(
        xlsxDraft.id
      );

      // AND SO IS THE LAST VISIBLE SHEET, so the walk covered the whole workbook rather than its first tab.
      const lastFound = await search(XLSX_SENTINELS.LAST_CELL, senderId);
      expect(lastFound.status).toBe(200);
      expect(letterResults(lastFound.body).map((result) => result.sourceId)).toContain(
        xlsxDraft.id
      );

      // THE CONTENT FAMILY EXISTS FOR IT, and within the same passage family the other formats use.
      const contentRows = (await indexRows(xlsxDraft.id)).filter(
        (row) => parseLetterPassageId(row.sourceId)?.kind === 'CONTENT'
      );
      expect(contentRows.length).toBeGreaterThan(0);
      expect(contentRows.length).toBeLessThanOrEqual(MAX_ATTACHMENT_CONTENT_CHUNKS);

      // NOTHING THE READER MUST NOT READ IS IN THE INDEXED BYTES, read back from the real `SearchDocument` rows.
      //
      // BOTH SIDES OF EVERY COMPARISON ARE NORMALIZED, through the SAME function the query path uses — so these
      // assertions are statements about what a user would find, and a negative case cannot pass vacuously.
      const indexed = contentRows.map((row) => row.searchText).join('\n');
      expect(indexed).toContain(normalizeForQuery(XLSX_SENTINELS.SHARED_FIRST));
      expect(indexed).toContain(normalizeForQuery(XLSX_SENTINELS.LAST_CELL));

      for (const hidden of [
        XLSX_SENTINELS.HIDDEN_SHEET,
        XLSX_SENTINELS.CHART_SHEET,
        XLSX_SENTINELS.PHONETIC,
      ]) {
        const normalizedHidden = normalizeForQuery(hidden);

        // The guard against a vacuous pass: the token is long enough to be distinctive and its normalized form is not
        // empty, so a `toContain` with the SAME input would be a real test — which is what makes the `not` meaningful.
        expect(normalizedHidden.length).toBeGreaterThan(8);
        expect(indexed).not.toContain(normalizedHidden);
      }

      // AND THE SEARCH ENDPOINT AGREES — a query for a hidden token finds no letter at all, not even this one.
      for (const hidden of [
        XLSX_SENTINELS.HIDDEN_SHEET,
        XLSX_SENTINELS.CHART_SHEET,
        XLSX_SENTINELS.PHONETIC,
      ]) {
        const hiddenSearch = await search(hidden, senderId);

        expect(hiddenSearch.status).toBe(200);
        expect(letterResults(hiddenSearch.body).map((result) => result.sourceId)).not.toContain(
          xlsxDraft.id
        );
      }

      // THE NAME PASSAGE STILL EXISTS, so the file is findable by its own name — the feature that must not regress.
      const byName = await search('letter-with-sheets', senderId);
      expect(letterResults(byName.body).map((result) => result.sourceId)).toContain(xlsxDraft.id);
      expect((await indexRows(xlsxDraft.id)).map((row) => row.sourceId)).toContain(
        letterAttachmentPassageId(xlsxDraft.id, uploaded.id)
      );
    }, 120_000);

    it('refuses a macro-enabled XLSX package by name, and still indexes the file name', async () => {
      // THE POLICY HALF OF THE ACCEPTANCE. The route accepts the type; the package declares a VBA project; the phase
      // refuses it (`xlsx_macro_enabled`), mints NO content passage — the stronger statement, because there is nothing
      // for a future authorization bug to authorize — and leaves the name passage exactly as it was.
      const macroDraft = await createDraft(senderId, {
        subject: `${SUBJECT_ATTACH} — صفحه‌گسترده ماکرو`,
        category: 'مکاتبات اداری',
      });
      createdLetterIds.push(macroDraft.id);

      const uploaded = await uploadFile(
        macroDraft.id,
        senderId,
        /*
         * THE NAME SAYS NOTHING ABOUT MACROS, ON PURPOSE. Two facts are being proven at once:
         *
         *  - the refusal is decided by the BYTES (`xl/vbaProject.bin` inside the package), never by the
         *    extension or the wording, so a `.xlsx` whose name advertises nothing is still refused;
         *  - `qzxw8`, `macrobytes` and `vj4k` occur in no other fixture, body, subject or file name — the
         *    suite's own probe discipline (see `ATTACH_CONFIDENTIAL_WORD`). This matters more than it looks:
         *    the semantic arm admits any document above `MIN_SEMANTIC_RESULT_SIMILARITY`, so a probe that
         *    shares tokens with a neighbour brings that neighbour back as a second card. Phase 8A measured
         *    exactly that with the first spelling of this fixture (`macro-enabled-spreadsheet-probe`, three
         *    tokens shared with the DOCX macro probe) — see the report.
         */
        'qzxw8-macrobytes-vj4k.xlsx',
        buildCanonicalXlsx({
          extraParts: [{ name: 'xl/vbaProject.bin', data: Buffer.from('macro', 'utf8') }],
        }),
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      );
      await sendWithRecipient(macroDraft.id, senderId, 'xlsx-macro');

      const macroContentRows = (await indexRows(macroDraft.id)).filter(
        (row) => parseLetterPassageId(row.sourceId)?.kind === 'CONTENT'
      );
      expect(macroContentRows).toHaveLength(0);

      // The token on its last visible sheet is therefore nowhere in the index.
      const lastCell = await search(XLSX_SENTINELS.LAST_CELL, senderId);
      expect(letterResults(lastCell.body).map((result) => result.sourceId)).not.toContain(
        macroDraft.id
      );

      // The NAME is still indexed, exactly as before this phase — and it is the ONLY answer to this
      // probe, which is why the probe carries no token any other fixture shares.
      const byName = await search('qzxw8-macrobytes-vj4k', senderId);
      const namedCards = letterResults(byName.body);
      expect(namedCards.map((result) => result.sourceId)).toEqual([macroDraft.id]);
      // The card is the NAME passage, not content: the file name is what the snippet carries, and a
      // refusal that had leaked a passage from the refused bytes could not produce this text.
      expect(namedCards[0].snippet).toContain('qzxw8-macrobytes-vj4k');
      expect((await indexRows(macroDraft.id)).map((row) => row.sourceId)).toContain(
        letterAttachmentPassageId(macroDraft.id, uploaded.id)
      );
    }, 120_000);

    it('withdraws the content family when the letter is trashed, and rebuilds it on restore', async () => {
      // A DRAFT, because the module's own soft-delete route is the draft route — this is the real lifecycle an
      // attachment-bearing letter goes through, and the RESTORE path is the same for every letter.
      const before = (await indexRows(draftWithContentId))
        .filter((row) => parseLetterPassageId(row.sourceId)?.kind === 'CONTENT')
        .map((row) => row.sourceId)
        .sort();
      expect(before.length).toBeGreaterThan(0);

      const trashed = await del(`/correspondence/drafts/${draftWithContentId}`, senderId);
      expect([200, 204]).toContain(trashed.status);

      const whileTrashed = await search(CONTENT_TOKEN_HEAD, senderId);
      expect(letterResults(whileTrashed.body).map((result) => result.sourceId)).not.toContain(
        draftWithContentId
      );

      // RESTORE through the module's own trash route, then let the rebuild land through the same adapter.
      const trashRow = await core.trashItem.findFirst({
        where: { entityId: draftWithContentId },
        select: { id: true },
      });
      expect(trashRow).not.toBeNull();

      const restored = await post(`/trash/${trashRow!.id}/restore`, senderId).send({});
      expect([200, 201, 204]).toContain(restored.status);

      // THE SAME PASSAGES COME BACK, by identity — the restore rebuilds from the authoritative rows, so a
      // content window is not renumbered or duplicated by the round trip.
      const after = (await indexRows(draftWithContentId))
        .filter((row) => parseLetterPassageId(row.sourceId)?.kind === 'CONTENT')
        .map((row) => row.sourceId)
        .sort();
      expect(after).toEqual(before);

      const searchAfter = await search(CONTENT_TOKEN_HEAD, senderId);
      expect(letterResults(searchAfter.body).map((result) => result.sourceId)).toContain(
        draftWithContentId
      );
    });

    it('withdraws the content family when the attachment is detached', async () => {
      const before = (await indexRows(draftWithContentId)).filter(
        (row) => parseLetterPassageId(row.sourceId)?.kind === 'CONTENT'
      );
      expect(before.length).toBeGreaterThan(0);

      const removed = await del(
        `/correspondence/attachments/${detachedContentAttachmentId}`,
        senderId
      );
      expect(removed.status).toBe(200);

      const contentAfter = (await indexRows(draftWithContentId)).filter(
        (row) => parseLetterPassageId(row.sourceId)?.kind === 'CONTENT'
      );
      expect(contentAfter).toHaveLength(0);

      const after = await search(CONTENT_TOKEN_HEAD, senderId);
      expect(letterResults(after.body).map((result) => result.sourceId)).not.toContain(
        draftWithContentId
      );
    });

    it('re-indexes idempotently: repeated refreshes leave ONE passage per window', async () => {
      const before = (await indexRows(contentLetterId)).map((row) => row.sourceId).sort();

      for (let attempt = 0; attempt < 2; attempt += 1) {
        await adapter.refresh(tenantAId, contentLetterId);
      }

      const after = (await indexRows(contentLetterId)).map((row) => row.sourceId).sort();
      expect(after).toEqual(before);
      expect(new Set(after).size).toBe(after.length);
    });

    it('never serializes the extracted text, the storage key or a content passage id', async () => {
      const res = await search(CONTENT_TOKEN_HEAD, senderId);
      const serialized = JSON.stringify(res.body);

      expect(serialized).toContain(contentLetterId);
      expect(serialized).not.toContain(contentStorageKey);
      expect(serialized).not.toContain(contentAttachmentId);
      // No passage id of the content family, and no file text beyond what the caller typed.
      expect(serialized).not.toMatch(/#c[0-9a-f-]+_\d/);
      expect(serialized).not.toContain('صورتجلسه انبار مرکزی');
      // No OBJECT PATH. The letter's own route legitimately contains `/admin/correspondence/`, so the assertion
      // is about the storage prefix — the one string that would mean a key escaped — rather than the word.
      expect(serialized).not.toContain(`correspondence/${contentLetterId}/`);
    });
  });
  /* ==========================================================================================================
   * PHASE SEARCH-CORRESPONDENCE-7 — THE TOKENS THE WORKSPACE ITSELF SHOWS
   *
   * Every test here answers ONE question the previous phases did not: can a user find a Correspondence record by
   * something THEY SEE in the workspace — the sender's name on an incoming card, the «فوری» badge, the folder they
   * filed the letter in — and is every one of those tokens withheld from a caller the workspace withholds it from?
   *
   * It runs against the SAME real graph: PostgreSQL, pgvector, the module's own routes, the platform's registry and
   * the deterministic embedding provider. The fixtures are created HERE rather than reused from the phases above, so
   * a failure names its own cause.
   * ======================================================================================================== */
  describe('workspace coverage: people, states and the personal archive', () => {
    const FOLDER_NAME = 'قراردادهای نگهداری آسانسور آزمون';
    const OTHER_FOLDER_NAME = 'پوشه همکار آزمون';
    const RENAMED_FOLDER = 'پوشه بازنام‌گذاری‌شده آزمون';

    const URGENT_SUBJECT = 'اطلاعیه قطعی برنامه‌ریزی‌شده آب ساختمان مرکزی آزمون';
    const BCC_SUBJECT = 'پیگیری قرارداد پشتیبانی آزمون';
    const REFERRAL_SUBJECT = 'بررسی پیشنهاد پیمانکار تجهیزات آزمون';
    const REFERRAL_INSTRUCTION = 'دستور ارجاع ویژه درباره پرونده محرمانه آزمون';

    let urgentLetterId: string;
    let bccLetterId: string;
    let referralLetterId: string;
    let bccUserId: string;
    let archiveFolderId: string;

    beforeAll(async () => {
      /* --- the «فوری» letter ------------------------------------------------------------------------ */
      const urgentDraft = await createDraft(senderId, {
        subject: URGENT_SUBJECT,
        category: 'مکاتبات اداری',
        urgency: 'URGENT',
        body: '<p>متن اطلاعیه بدون واژه وضعیت</p>',
      });
      urgentLetterId = urgentDraft.id;
      await patch(`/correspondence/drafts/${urgentLetterId}`, senderId).send({
        recipientIds: [recipientId],
      });
      expect(
        (await sendDraft(senderId, urgentLetterId, `corr-search-${runId}-urgent`)).status
      ).toBe(200);

      /* --- the letter with a BCC addressee, whose NAME must stay out of the index --------------------- */
      bccUserId = await makeUser(tenantAId, 'بهنامکامرانی');
      const bccDraft = await createDraft(senderId, {
        subject: BCC_SUBJECT,
        category: 'مکاتبات اداری',
        body: '<p>متن پیگیری قرارداد پشتیبانی</p>',
      });
      bccLetterId = bccDraft.id;
      const bccRecipients = await patch(`/correspondence/drafts/${bccLetterId}`, senderId).send({
        recipientIds: [recipientId],
        bccIds: [bccUserId],
      });
      expect(bccRecipients.status).toBe(200);
      expect((await sendDraft(senderId, bccLetterId, `corr-search-${runId}-bcc`)).status).toBe(200);

      /* --- the referral letter, whose INSTRUCTION must stay out of the index ------------------------ */
      const referralDraft = await createDraft(senderId, {
        subject: REFERRAL_SUBJECT,
        category: 'مکاتبات اداری',
        body: '<p>متن بررسی پیشنهاد پیمانکار</p>',
      });
      referralLetterId = referralDraft.id;
      await patch(`/correspondence/drafts/${referralLetterId}`, senderId).send({
        recipientIds: [recipientId],
      });
      expect(
        (await sendDraft(senderId, referralLetterId, `corr-search-${runId}-referral`)).status
      ).toBe(200);

      const referral = await post(`/correspondence/${referralLetterId}/referrals`, senderId).send({
        toUserId: managerBId,
        level: 'REVIEW',
        instruction: REFERRAL_INSTRUCTION,
      });
      expect(referral.status).toBe(201);
    });
    it('finds an INCOMING letter by the SENDER’s display name, and only for somebody who may read it', async () => {
      // The recipient's inbox card names the sender, so the sender's name is a word the recipient can type.
      const byRecipient = await search('فرستنده آزمون', recipientId);
      expect(letterResults(byRecipient.body).map((result) => result.sourceId)).toContain(
        taxLetterId
      );

      // The sender's OWN sent list shows the recipients' names, so the reverse direction works too.
      const bySender = await search('گیرنده آزمون', senderId);
      expect(letterResults(bySender.body).map((result) => result.sourceId)).toContain(taxLetterId);

      // ...and a same-tenant stranger still gets nothing at all: a name in the index is not an access grant.
      const stranger = await search('فرستنده آزمون', strangerId);
      expect(letterResults(stranger.body)).toEqual([]);
      expect(stranger.body.count).toBe(0);
    });

    it('NEVER indexes a BCC addressee’s name, so a TO recipient cannot learn who else was addressed', async () => {
      // The module's own detail page masks BCC identities from every viewer but the sender. If the index carried the
      // name anyway, this search — made by the TO recipient, who MAY read the letter — would answer it.
      const byRecipient = await search('بهنامکامرانی', recipientId);
      // The passage simply does not exist, so the letter id can never appear — whatever else the semantic arm offers
      // for a query it does not recognize (the deterministic provider is honest about being noisy).
      expect(letterResults(byRecipient.body).map((result) => result.sourceId)).not.toContain(
        bccLetterId
      );

      // The BCC addressee IS a participant and may read the letter: the positive control is that the letter is
      // findable by its own subject, so the negative above is not the sound of a broken fixture.
      const bccBySubject = await search(BCC_SUBJECT, bccUserId);
      expect(letterResults(bccBySubject.body).map((result) => result.sourceId)).toContain(
        bccLetterId
      );
    });

    it('finds a letter by the «فوری» badge, and adds no such token to an ordinary letter', async () => {
      const urgent = await search('فوری', recipientId);
      expect(letterResults(urgent.body).map((result) => result.sourceId)).toContain(urgentLetterId);

      // A NORMAL letter carries no urgency token at all, so the same query must not retrieve it. This is what keeps
      // «عادی» out of the corpus: a default state is not a searchable fact.
      expect(letterResults(urgent.body).map((result) => result.sourceId)).not.toContain(
        taxLetterId
      );
    });

    it('finds a letter by its CLASSIFICATION label, and still refuses it to a manager without the grant', async () => {
      // The recipient was addressed on the محرمانه letter, so the badge is on their card and the word finds it.
      const participant = await search('محرمانه', recipientId);
      expect(letterResults(participant.body).map((result) => result.sourceId)).toContain(
        confidentialLetterId
      );

      // managerB holds `correspondence.manage` but NOT `correspondence.confidential.read` on this cluster (the suite
      // withholds it for the run), so the LABEL being in the index cannot hand them the letter.
      const manager = await search('محرمانه', managerBId);
      expect(letterResults(manager.body).map((result) => result.sourceId)).not.toContain(
        confidentialLetterId
      );
    });
    it('finds a letter by the PERSONAL FOLDER it was filed in, and by nobody else’s folder', async () => {
      const folder = await post('/correspondence/archive/folders', recipientId).send({
        name: FOLDER_NAME,
      });
      expect(folder.status).toBe(201);
      archiveFolderId = folder.body.id;

      const archived = await post(`/correspondence/${taxLetterId}/archive`, recipientId).send({
        folderId: archiveFolderId,
      });
      // The archive route is explicitly `@HttpCode(200)`; folder creation is 201.
      expect(archived.status).toBe(200);

      // THE OWNER finds it BY THE FOLDER NAME — the gap this phase closes.
      const mine = await search(FOLDER_NAME, recipientId);
      const mineHits = letterResults(mine.body);
      // THE OWNER finds it BY THE FOLDER NAME — the gap this phase closes — and matches LEXICALLY, which is the
      // precise claim: the folder name is in this letter's indexed text, not merely that a search returned it.
      const mineHit = mineHits.find((result) => result.sourceId === taxLetterId);
      expect(mineHit).toBeDefined();
      expect(mineHit?.matchedBy.lexical).toBe(true);

      // THE SENDER of the very same letter may read it and still has no business knowing which folder a colleague
      // filed it under: the entry is not theirs, so the passage is not theirs.
      const sender = await search(FOLDER_NAME, senderId);
      expect(letterResults(sender.body).map((result) => result.sourceId)).not.toContain(
        taxLetterId
      );

      // A SECOND user filing the SAME letter elsewhere must not answer the first user's query.
      const otherFolder = await post('/correspondence/archive/folders', senderId).send({
        name: OTHER_FOLDER_NAME,
      });
      expect(otherFolder.status).toBe(201);
      const otherArchive = await post(`/correspondence/${taxLetterId}/archive`, senderId).send({
        folderId: otherFolder.body.id,
      });
      expect(otherArchive.status).toBe(200);

      const notMine = await search(OTHER_FOLDER_NAME, recipientId);
      expect(letterResults(notMine.body).map((result) => result.sourceId)).not.toContain(
        taxLetterId
      );

      // ...while the colleague's own query DOES answer, which is what proves the family is indexed at all rather than
      // silently dropped for everybody.
      const theirOwn = await search(OTHER_FOLDER_NAME, senderId);
      const theirHit = letterResults(theirOwn.body).find(
        (result) => result.sourceId === taxLetterId
      );
      expect(theirHit?.matchedBy.lexical).toBe(true);
    });

    it('withdraws the folder token on unarchive, follows a RENAME, and restores it on re-archive', async () => {
      const removed = await del(`/correspondence/${taxLetterId}/archive`, recipientId);
      expect(removed.status).toBe(200);

      const afterRemoval = await search(FOLDER_NAME, recipientId);
      expect(letterResults(afterRemoval.body).map((result) => result.sourceId)).not.toContain(
        taxLetterId
      );

      // A RENAME must move the token: the folder's NAME is the searchable text, so the old name has to stop matching
      // without the letter being touched at all.
      const renamed = await patch(
        `/correspondence/archive/folders/${archiveFolderId}`,
        recipientId
      ).send({ name: RENAMED_FOLDER });
      expect(renamed.status).toBe(200);

      const reArchived = await post(`/correspondence/${taxLetterId}/archive`, recipientId).send({
        folderId: archiveFolderId,
      });
      expect(reArchived.status).toBe(200);

      const byNewName = await search(RENAMED_FOLDER, recipientId);
      expect(
        letterResults(byNewName.body).find((result) => result.sourceId === taxLetterId)?.matchedBy
          .lexical
      ).toBe(true);

      const byOldName = await search(FOLDER_NAME, recipientId);
      expect(letterResults(byOldName.body).map((result) => result.sourceId)).not.toContain(
        taxLetterId
      );
    });

    it('never indexes a REFERRAL instruction: the target may read the letter, not the note', async () => {
      // The referral target can already find the parent letter through its own metadata — that is the existing
      // coverage, asserted first so the negatives below cannot pass vacuously.
      const target = await search(REFERRAL_SUBJECT, managerBId);
      expect(letterResults(target.body).map((result) => result.sourceId)).toContain(
        referralLetterId
      );

      // The INSTRUCTION is private: `listReferrals` shows a participant only their OWN referral rows, and the note is
      // visible to the referrer and the target alone. If it had been indexed, every viewer of the letter could find it.
      const instruction = await search(REFERRAL_INSTRUCTION, recipientId);
      expect(letterResults(instruction.body).map((result) => result.sourceId)).not.toContain(
        referralLetterId
      );

      const targetCannotFindTheNote = await search('دستور ارجاع ویژه', managerBId);
      expect(
        letterResults(targetCannotFindTheNote.body).map((result) => result.sourceId)
      ).not.toContain(referralLetterId);
    });

    it('re-indexes the new families idempotently, without duplicating a single passage', async () => {
      const before = await indexRows(taxLetterId);
      const archiveBefore = before.filter((row) => /#f[0-9a-f-]{36}$/.test(row.sourceId));

      await adapter.refresh(tenantAId, taxLetterId);
      await adapter.refresh(tenantAId, taxLetterId);

      const after = await indexRows(taxLetterId);
      const archiveAfter = after.filter((row) => /#f[0-9a-f-]{36}$/.test(row.sourceId));

      // ONE row per family member, before and after: identity is the entry id, so a second upsert overwrites rather
      // than appends. The letter was re-archived above, so at least one entry is expected by now.
      expect(archiveAfter).toHaveLength(archiveBefore.length);
      expect(archiveAfter.length).toBeGreaterThanOrEqual(1);
      expect(after).toHaveLength(before.length);

      // The passage carries the FOLDER NAME and nothing else — no subject, no letter number.
      for (const row of archiveAfter) {
        expect(row.searchText).not.toContain(SUBJECT_TAX);
        expect(row.searchText).not.toContain(taxLetterNumber);
      }
    });
  });
  /* ============================================================================================
   * PHASE SEARCH-CORRESPONDENCE-12 — REAL POSTGRESQL ACCEPTANCE OF THE OFFICIAL LETTER DATE, A
   * TENANT-SCOPED `--no-content` BACKFILL, AND READ-ONLY RECONCILIATION.
   *
   * WHAT IS REAL HERE, AND WHAT IS THE ONE DOUBLE
   * --------------------------------------------
   *   REAL — PostgreSQL 16 + pgvector 0.8.7: the disposable cluster this phase created, whose
   *          identity is attested with `pg_control_system()` and pinned in `apps/api/.env.e2e`. The
   *          harness refuses any cluster that cannot match that pin.
   *   REAL — the projection. Letters are created, dated, edited, sent, trashed and restored through
   *          the module's OWN HTTP routes, so every `#d` row asserted below is a lifecycle hook's
   *          work and not a test writing the index by hand.
   *   REAL — retrieval: `GET /search` -> the shared normaliser -> the platform's hybrid pipeline ->
   *          the PostgreSQL lexical statement (`plainto_tsquery('simple', ...)` against the GENERATED
   *          `searchVector`) -> source dispatch -> the adapter's authoritative re-read -> one card.
   *   REAL — the operator commands. `search:backfill:correspondence` and
   *          `search:reconcile:correspondence` are spawned as CHILD PROCESSES with the exact
   *          documented flags, against this cluster, and their stdout/exit codes are asserted.
   *   DOUBLE — the EMBEDDING PROVIDER, and nothing else. The deterministic, in-process
   *          OpenAI-compatible endpoint installed at module scope above answers `/v1/embeddings`, so
   *          the production provider still builds the request and still validates the response
   *          width, while the vector is a deterministic function of the text. No commercial
   *          provider is exercised and this suite does not claim otherwise.
   *
   * WHY EVERY EXPECTED DATE IS A LITERAL
   * -----------------------------------
   * `'1405/04/10 1405/4/10'` is written out, never recomputed with `letterDateSearchText`. A test
   * that called the helper to predict the helper would pass for ANY implementation, including a
   * wrong one. The Asia/Tehran boundary is asserted STRUCTURALLY instead: the stored instant must
   * sit at 20:30Z, which is 00:00 Tehran — so a UTC-read regression (a date projected one day early)
   * fails here instead of looking like a typo in a fixture.
   * ========================================================================================== */
  describe('official letter date (PHASE 12: real PostgreSQL retrieval, tenant-scoped backfill, reconciliation)', () => {
    /** The official date of the primary fixture: canonical and compact spellings DIFFER. */
    const DATE = '1405/04/10';
    /**
     * THE STORED PROJECTION OF `DATE`, written out literally.
     *
     * TWO FACTS, DELIBERATELY ASSERTED SEPARATELY LATER. The value the adapter HANDS OVER is
     * `'1405/04/10 1405/4/10'` (the canonical key, then the compact spelling a person types), but
     * `SearchDocument.searchText` stores the platform's ONE normalised form, in which `/` is a token
     * separator — so the ROW reads `'1405 04 10 1405 4 10'`. The authorized SNIPPET, by contrast, is
     * built from the un-normalised value, so it still shows `1405/04/10`. Both are asserted below,
     * which is why the slash is present in one expectation and absent from the other.
     *
     * Nothing here is recomputed with `letterDateSearchText` or `normalizeForIndex`: a test that
     * predicted the implementation with the implementation would pass for any implementation.
     */
    const DATE_TEXT = '1405 04 10 1405 4 10';
    /** The previous Jalali day: same year and month. A near match that must stay a SEPARATE letter. */
    const DATE_NEAR = '1405/04/09';
    const DATE_NEAR_TEXT = '1405 04 09 1405 4 9';
    /** Where the corrected letter's date moves TO. A different month, so no token can collide. */
    const DATE_CORRECTED_TO = '1405/05/02';
    const DATE_CORRECTED_TEXT = '1405 05 02 1405 5 2';
    /** The date a DRAFT carries before it is CLEARED through the module's own update route. */
    const DATE_CLEARED = '1405/04/11';
    /** A CONFIDENTIAL letter's date: a fact an unauthorized caller must never see. */
    const DATE_CONFIDENTIAL = '1405/06/15';
    /** A DRAFT's date, used for the soft-delete/restore pair. */
    const DATE_TRASHED = '1405/09/05';
    /** Tenant C - the clean partition the backfill and reconciliation are proven on. */
    const DATE_C_FIRST = '1405/08/01';
    const DATE_C_SECOND = '1405/08/02';

    /** Subjects. ASCII on purpose: no probe below depends on them, and none may collide with a date. */
    const SUBJECT_DATE_A = 'phase-twelve-date-primary';
    const SUBJECT_DATE_NEAR = 'phase-twelve-date-neighbour';
    const SUBJECT_DATE_CORRECTED = 'phase-twelve-date-corrected';
    const SUBJECT_DATE_CLEARED = 'phase-twelve-date-cleared';
    const SUBJECT_DATE_CONFIDENTIAL = 'phase-twelve-date-confidential';
    const SUBJECT_DATE_TRASHED = 'phase-twelve-date-trashed';
    const SUBJECT_DATE_UNDATED = 'phase-twelve-date-undated-draft';
    const SUBJECT_DATE_FOREIGN = 'phase-twelve-date-foreign';
    const SUBJECT_DATE_C_FIRST = 'phase-twelve-date-c-first';
    const SUBJECT_DATE_C_SECOND = 'phase-twelve-date-c-second';
    const SUBJECT_DATE_C_UNDATED = 'phase-twelve-date-c-undated';

    /** The repository's api workspace - the cwd every operator command is documented from. */
    const API_DIR = join(__dirname, '..');
    let dateLetterId: string;
    let nearDateLetterId: string;
    let correctedDateLetterId: string;
    let clearedDateDraftId: string;
    let undatedDraftId: string;
    let confidentialDateLetterId: string;
    let trashedDateDraftId: string;
    let foreignDateLetterId: string;

    let tenantCId: string;
    let tenantCOwnerId: string;
    let tenantCRecipientId: string;
    let cFirstLetterId: string;
    let cSecondLetterId: string;
    let cUndatedDraftId: string;

    /** The rows of the date family, read with raw SQL because `embedding` is an Unsupported column. */
    const dateRows = async (letterId: string) =>
      core.$queryRaw<
        Array<{
          sourceId: string;
          searchText: string;
          tenantId: string | null;
          sourceUpdatedAt: Date;
        }>
      >`
        SELECT "sourceId", "searchText", "tenantId", "sourceUpdatedAt"
        FROM "SearchDocument"
        WHERE "sourceKey" = ${CORRESPONDENCE_LETTER_SEARCH_SOURCE_KEY}
          AND "sourceId" = ${letterDatePassageId(letterId)}
        ORDER BY "sourceId"
      `;

    const dateRow = async (letterId: string) => (await dateRows(letterId))[0] ?? null;

    /**
     * THE LEXICAL VIEW OF ONE SEARCH RESPONSE.
     *
     * A date query is a HYBRID query, and the semantic arm legitimately returns other letters: the
     * deterministic test embedding collides on numeric tokens, so `1405/04/10` is *similar* to every
     * other document mentioning 1405. "This letter must not appear in the response AT ALL" is
     * therefore a claim the pipeline never made, and asserting it would test the fake embedding
     * rather than the date family.
     *
     * What the date family DOES guarantee — see `letter-date-text.ts` §"why the date is not an
     * identifier" — is a match through the ORDINARY LEXICAL ARM on that day's tokens. So every
     * appearance and disappearance assertion below is written against this set: precise, and
     * falsifiable in the direction that matters.
     */
    const lexicallyMatched = (body: SearchResponseDto): Set<string> =>
      new Set(
        letterResults(body)
          .filter((result) => result.matchedBy.lexical)
          .map((result) => result.sourceId)
      );

    /**
     * THE TSVECTOR ITSELF, asked directly. This is the evidence that the DATE is in the LEXICAL field
     * rather than only in the vector — the statement mirrors `search.repository.ts` exactly
     * (`plainto_tsquery('simple', ...)` against the generated `searchVector`), so a result that only
     * the semantic arm could have produced cannot masquerade as a lexical match.
     */
    const dateLexicalMatch = async (letterId: string, normalizedQuery: string) => {
      const rows = await core.$queryRaw<Array<{ n: bigint }>>`
        SELECT count(*)::bigint AS n
        FROM "SearchDocument"
        WHERE "sourceKey" = ${CORRESPONDENCE_LETTER_SEARCH_SOURCE_KEY}
          AND "sourceId" = ${letterDatePassageId(letterId)}
          AND "searchVector" @@ plainto_tsquery('simple', ${normalizedQuery})
      `;
      return Number(rows[0]?.n ?? 0);
    };

    /** Independent SQL counts of the date family for ONE tenant - never the reconciler's own numbers. */
    const datePassageCensus = async (tenantId: string) => {
      const rows = await core.$queryRaw<Array<{ rows: bigint; letters: bigint }>>`
        SELECT count(*)::bigint AS rows,
               count(DISTINCT split_part("sourceId", '#', 1))::bigint AS letters
        FROM "SearchDocument"
        WHERE "sourceKey" = ${CORRESPONDENCE_LETTER_SEARCH_SOURCE_KEY}
          AND "tenantId" = ${tenantId}
          AND "sourceId" LIKE '%#d'
      `;
      return { rows: Number(rows[0]?.rows ?? 0), letters: Number(rows[0]?.letters ?? 0) };
    };

    /**
     * Runs an operator command as a CHILD PROCESS and returns its exit code plus both streams.
     *
     * ASYNCHRONOUS ON PURPOSE. `execSync` would BLOCK this process's event loop — and the
     * deterministic embedding endpoint lives in THIS process, so the child's `/v1/embeddings` call
     * would never be answered and the run would deadlock. Awaiting the child keeps the server alive.
     */
    const runOperatorCommand = (
      args: readonly string[]
    ): Promise<{ code: number | null; stdout: string; stderr: string }> =>
      new Promise((resolve) => {
        const child = spawn('npm', [...args], {
          cwd: API_DIR,
          shell: true,
          env: { ...process.env },
        });
        let stdout = '';
        let stderr = '';
        child.stdout?.on('data', (chunk) => {
          stdout += String(chunk);
        });
        child.stderr?.on('data', (chunk) => {
          stderr += String(chunk);
        });
        child.on('close', (code) => resolve({ code, stdout, stderr }));
        child.on('error', () => resolve({ code: null, stdout, stderr: `${stderr}spawn failed` }));
      });
    /** Creates a DRAFT with an official date, addresses it and SENDS it through the routes. */
    const createSentDatedLetter = async (params: {
      caller: string;
      recipient: string;
      subject: string;
      letterDate?: string | null;
      /** Only the CONFIDENTIAL case needs it, and only an author holding `confidential.manage`. */
      classification?: 'NORMAL' | 'CONFIDENTIAL';
    }): Promise<string> => {
      const draft = await createDraft(params.caller, {
        subject: params.subject,
        body: `<p>${params.subject}</p>`,
        ...(params.letterDate !== undefined ? { letterDate: params.letterDate } : {}),
        ...(params.classification !== undefined ? { classification: params.classification } : {}),
      });
      const addressed = await patch(`/correspondence/drafts/${draft.id}`, params.caller).send({
        recipientIds: [params.recipient],
      });
      expect(addressed.status).toBe(200);
      const sent = await sendDraft(params.caller, draft.id, `${params.subject}-${runId}`);
      expect(sent.status).toBe(200);
      return draft.id;
    };

    beforeAll(async () => {
      // TENANT A — the mission's synthetic corpus. Every letter is created through the module's own
      // routes, so its `#d` passage is produced by the send lifecycle and by nothing else.
      dateLetterId = await createSentDatedLetter({
        caller: senderId,
        recipient: recipientId,
        subject: SUBJECT_DATE_A,
        letterDate: DATE,
      });
      nearDateLetterId = await createSentDatedLetter({
        caller: senderId,
        recipient: recipientId,
        subject: SUBJECT_DATE_NEAR,
        letterDate: DATE_NEAR,
      });
      // CORRECTION FIXTURE — a DRAFT, because a sent letter is deliberately immutable
      // (`isLetterEditable`). It is corrected through the module's own PATCH route below and SENT
      // afterwards, so the test covers both halves of the real lifecycle.
      correctedDateLetterId = (
        await createDraft(senderId, {
          subject: SUBJECT_DATE_CORRECTED,
          body: `<p>${SUBJECT_DATE_CORRECTED}</p>`,
          letterDate: DATE,
        })
      ).id;
      const correctedAddressed = await patch(
        `/correspondence/drafts/${correctedDateLetterId}`,
        senderId
      ).send({ recipientIds: [recipientId] });
      expect(correctedAddressed.status).toBe(200);
      confidentialDateLetterId = await createSentDatedLetter({
        caller: managerAId,
        recipient: recipientId,
        subject: SUBJECT_DATE_CONFIDENTIAL,
        letterDate: DATE_CONFIDENTIAL,
        // CONFIDENTIAL is the point of this fixture: the date is a fact whose DISCLOSURE is what must
        // be refused, so the letter must actually carry the classification.
        classification: 'CONFIDENTIAL',
      });

      // UNDATED. A DRAFT carries no official date until a human fills the field in, so this is the
      // ONLY state the domain produces with `letterDate = null` — and it must mint no passage.
      undatedDraftId = (
        await createDraft(senderId, {
          subject: SUBJECT_DATE_UNDATED,
          body: `<p>${SUBJECT_DATE_UNDATED}</p>`,
        })
      ).id;

      // A DRAFT that DOES carry a date: the clear-date case, plus one more for trash/restore.
      clearedDateDraftId = (
        await createDraft(senderId, {
          subject: SUBJECT_DATE_CLEARED,
          body: `<p>${SUBJECT_DATE_CLEARED}</p>`,
          letterDate: DATE_CLEARED,
        })
      ).id;
      trashedDateDraftId = (
        await createDraft(senderId, {
          subject: SUBJECT_DATE_TRASHED,
          body: `<p>${SUBJECT_DATE_TRASHED}</p>`,
          letterDate: DATE_TRASHED,
        })
      ).id;

      // TENANT B — the SAME official date as tenant A's primary letter, so isolation is measured on
      // the exact value rather than on an unrelated probe.
      foreignDateLetterId = await createSentDatedLetter({
        caller: foreignId,
        recipient: foreignPeerId,
        subject: SUBJECT_DATE_FOREIGN,
        letterDate: DATE,
      });

      // TENANT C — a clean partition. Nothing else in this suite writes to it, which is what lets the
      // reconciliation assert a real "findings: NONE" rather than a filtered subset of one.
      const tenantC = await core.tenant.create({ data: { code: `corr-search-c-${runId}` } });
      createdTenants.push(tenantC.id);
      tenantCId = tenantC.id;
      tenantCOwnerId = await makeUser(tenantCId, 'owner-c');
      tenantCRecipientId = await makeUser(tenantCId, 'recipient-c');

      cFirstLetterId = await createSentDatedLetter({
        caller: tenantCOwnerId,
        recipient: tenantCRecipientId,
        subject: SUBJECT_DATE_C_FIRST,
        letterDate: DATE_C_FIRST,
      });
      cSecondLetterId = await createSentDatedLetter({
        caller: tenantCOwnerId,
        recipient: tenantCRecipientId,
        subject: SUBJECT_DATE_C_SECOND,
        letterDate: DATE_C_SECOND,
      });
      cUndatedDraftId = (
        await createDraft(tenantCOwnerId, {
          subject: SUBJECT_DATE_C_UNDATED,
          body: `<p>${SUBJECT_DATE_C_UNDATED}</p>`,
        })
      ).id;
    }, 180_000);
    /* ---------------------------------------------------------------------------------------- *
     * 1. THE CONTRACT, RE-ATTESTED ON REAL ROWS  (§3)
     * ---------------------------------------------------------------------------------------- */
    it('projects exactly ONE #d passage, carrying both spellings of the official day', async () => {
      const rows = await dateRows(dateLetterId);
      expect(rows).toHaveLength(1);
      expect(rows[0].sourceId).toBe(letterDatePassageId(dateLetterId));
      // The literal expectation: canonical key, then the compact spelling a person types.
      expect(rows[0].searchText).toBe(DATE_TEXT);
      expect(rows[0].tenantId).toBe(tenantAId);

      // THE ASIA/TEHRAN BOUNDARY, asserted structurally instead of re-derived. `letterDateToInstant`
      // stores 00:00 Tehran; Iran has been a fixed UTC+03:30 with no DST since 2022, so that instant
      // is 20:30Z on the PREVIOUS UTC day. A UTC read of this column would project the day BEFORE the
      // one on the letter — which is exactly the defect this assertion makes visible.
      const stored = await corrDb.letter.findUniqueOrThrow({
        where: { id: dateLetterId },
        select: { letterDate: true },
      });
      expect(stored.letterDate).not.toBeNull();
      expect(stored.letterDate!.getUTCHours()).toBe(20);
      expect(stored.letterDate!.getUTCMinutes()).toBe(30);
    });

    it('mints NO #d passage for a letter that states no date, and one for a draft that does', async () => {
      expect(await dateRows(undatedDraftId)).toHaveLength(0);
      const dated = await dateRows(clearedDateDraftId);
      expect(dated).toHaveLength(1);
      expect(dated[0].searchText).toBe('1405 04 11 1405 4 11');
    });

    it('refuses every id the date family did not mint, and stays disjoint from the other four', async () => {
      // The parser is the FAIL-CLOSED gate `authorize` and `discard` both lean on: an id this module
      // did not mint is not evidence of anything, so it must resolve to `null` rather than be
      // generously interpreted.
      for (const invalid of [
        `${dateLetterId}#d0`,
        `${dateLetterId}#dx`,
        `${dateLetterId}#date`,
        `${dateLetterId}#D`,
        `${dateLetterId}#d#d`,
      ]) {
        expect(parseLetterPassageId(invalid)).toBeNull();
      }

      // The one id it DID mint parses back to its letter, and the date selector is a bare mark with
      // nothing after it — the value is never part of the identity, which is what makes a corrected
      // date an ordinary upsert rather than a new row plus an unnameable orphan.
      expect(parseLetterPassageId(letterDatePassageId(dateLetterId))).toEqual({
        kind: 'DATE',
        letterId: dateLetterId,
      });

      // DISJOINT BY ALPHABET: a body selector is digits, the other two start with `a` / `c` / `f`.
      expect(parseLetterPassageId(`${dateLetterId}#0`)).toEqual({
        kind: 'BODY',
        letterId: dateLetterId,
        chunkIndex: 0,
      });
    });
    /* ---------------------------------------------------------------------------------------- *
     * 2. THE MOST IMPORTANT GATE — REAL POSTGRESQL RETRIEVAL THROUGH THE REAL SEARCH PATH (§6)
     * ---------------------------------------------------------------------------------------- */
    it('retrieves the dated letter LEXICALLY from PostgreSQL by its canonical Jalali date', async () => {
      const res = await search(DATE, recipientId);
      expect(res.status).toBe(200);

      const hit = letterResults(res.body).find((result) => result.sourceId === dateLetterId);
      expect(hit).toBeDefined();

      // THE LEXICAL ARM ANSWERED. `matchedBy.lexical` is the platform's own statement that the
      // tsvector matched — a semantic-only result would carry `lexical: false` and fail here.
      expect(hit?.matchedBy.lexical).toBe(true);

      // ...AND THE DATABASE AGREES, asked directly: the GENERATED `searchVector` of the `#d` row
      // satisfies the same `plainto_tsquery('simple', ...)` the repository issues. This is the
      // evidence that separates a real lexical hit from an in-memory or semantic-only claim.
      expect(await dateLexicalMatch(dateLetterId, normalizeForQuery(DATE))).toBe(1);
    });

    it('retrieves the SAME letter by the compact spelling a person actually types', async () => {
      const res = await search('1405/4/10', recipientId);
      expect(letterResults(res.body).map((result) => result.sourceId)).toContain(dateLetterId);
      expect(await dateLexicalMatch(dateLetterId, '1405 4 10')).toBe(1);
    });

    it('retrieves it through the shared normaliser for Persian and Arabic-Indic digit input', async () => {
      // Persian digits — what the Persian UI's own date formatter renders.
      const persian = await search('۱۴۰۵/۰۴/۱۰', recipientId);
      expect(letterResults(persian.body).map((result) => result.sourceId)).toContain(dateLetterId);

      // Arabic-Indic digits — the other script the platform's normaliser folds.
      const arabic = await search('١٤٠٥/٠٤/١٠', recipientId);
      expect(letterResults(arabic.body).map((result) => result.sourceId)).toContain(dateLetterId);
    });

    it('keeps a NEAR date a separate letter in both directions', async () => {
      const near = await search(DATE_NEAR, recipientId);
      const nearLexical = lexicallyMatched(near.body);
      expect(nearLexical.has(nearDateLetterId)).toBe(true);
      // The neighbouring DAY must not be reached lexically by this day's tokens.
      expect(nearLexical.has(dateLetterId)).toBe(false);
      expect((await dateRow(nearDateLetterId))?.searchText).toBe(DATE_NEAR_TEXT);

      const primary = await search(DATE, recipientId);
      const primaryLexical = lexicallyMatched(primary.body);
      expect(primaryLexical.has(dateLetterId)).toBe(true);
      expect(primaryLexical.has(nearDateLetterId)).toBe(false);
    });

    it('shows the matched date in the authorized snippet and leaks no internal identity', async () => {
      const res = await search(DATE, recipientId);
      const hit = letterResults(res.body).find((result) => result.sourceId === dateLetterId)!;

      // The snippet is built from the value the caller MATCHED, not from an unrelated body line.
      expect(hit.snippet).toContain('1405/04/10');

      const serialized = JSON.stringify(hit);
      expect(serialized).not.toContain(tenantAId);
      // The internal passage id must never reach a client: the card is the LETTER.
      expect(serialized).not.toContain(letterDatePassageId(dateLetterId));
      expect(serialized).not.toContain('#d');
    });
    /* ---------------------------------------------------------------------------------------- *
     * 3. AUTHORIZATION AND TENANT ISOLATION (§9) — the projection is not an access boundary
     * ---------------------------------------------------------------------------------------- */
    it('gives the date to a participant, one to the granted manager, and NONE to a stranger', async () => {
      const asSender = await search(DATE, senderId);
      expect(letterResults(asSender.body).map((result) => result.sourceId)).toContain(dateLetterId);

      const asRecipient = await search(DATE, recipientId);
      expect(letterResults(asRecipient.body).map((result) => result.sourceId)).toContain(
        dateLetterId
      );

      // An ADMIN who is not a participant still reaches an ORDINARY letter in its own tenant — the
      // existing manager edge, unchanged by this phase.
      const asManager = await search(DATE, managerBId);
      expect(letterResults(asManager.body).map((result) => result.sourceId)).toContain(
        dateLetterId
      );

      // A same-tenant user with no edge and no grant reaches NOTHING — not one card, not one snippet.
      const asStranger = await search(DATE, strangerId);
      expect(letterResults(asStranger.body)).toHaveLength(0);
    });

    it('never crosses a tenancy, even when both tenancies hold the IDENTICAL date', async () => {
      // The premise, asserted first so the negatives below cannot pass vacuously.
      const foreignRow = await dateRow(foreignDateLetterId);
      expect(foreignRow?.tenantId).toBe(tenantBId);
      expect(foreignRow?.searchText).toBe(DATE_TEXT);

      const tenantBView = await search(DATE, foreignId);
      const bIds = letterResults(tenantBView.body).map((result) => result.sourceId);
      expect(bIds).toContain(foreignDateLetterId);
      expect(bIds).not.toContain(dateLetterId);

      const tenantAView = await search(DATE, recipientId);
      const aIds = letterResults(tenantAView.body).map((result) => result.sourceId);
      expect(aIds).toContain(dateLetterId);
      expect(aIds).not.toContain(foreignDateLetterId);
    });

    it('does not leak a CONFIDENTIAL letter date to an ADMIN without the entitlement', async () => {
      // The recipient is a participant, so the date is theirs and the projection is real.
      const asRecipient = await search(DATE_CONFIDENTIAL, recipientId);
      expect(letterResults(asRecipient.body).map((result) => result.sourceId)).toContain(
        confidentialDateLetterId
      );
      expect(await dateRows(confidentialDateLetterId)).toHaveLength(1);

      // `managerB` is an ADMIN whose `correspondence.confidential.read` grant is WITHHELD for this
      // run. The passage exists and is non-confidential in isolation — the PARENT's authoritative
      // visibility is what refuses it, which is precisely the rule this assertion pins.
      const asWithheldManager = await search(DATE_CONFIDENTIAL, managerBId);
      expect(letterResults(asWithheldManager.body).map((result) => result.sourceId)).not.toContain(
        confidentialDateLetterId
      );

      // The author is a participant, so they still find it.
      const asAuthor = await search(DATE_CONFIDENTIAL, managerAId);
      expect(letterResults(asAuthor.body).map((result) => result.sourceId)).toContain(
        confidentialDateLetterId
      );
    });
    /* ---------------------------------------------------------------------------------------- *
     * 4. CORRECTION — the same fixed identity, updated IN PLACE  (§8.2)
     * ---------------------------------------------------------------------------------------- */
    it('corrects a date in place: same #d identity, new text, the old day stops answering', async () => {
      const before = await dateRow(correctedDateLetterId);
      expect(before?.searchText).toBe(DATE_TEXT);

      // The module's OWN edit route. The draft is editable, and the update hook re-projects.
      const updated = await patch(`/correspondence/drafts/${correctedDateLetterId}`, senderId).send(
        {
          letterDate: DATE_CORRECTED_TO,
        }
      );
      expect(updated.status).toBe(200);

      const after = await dateRows(correctedDateLetterId);
      // ONE row, under the SAME id — a value-carrying identity would have minted a second row here
      // and left the first one unnameable, i.e. a superseded date in the shared index forever.
      expect(after).toHaveLength(1);
      expect(after[0].sourceId).toBe(before!.sourceId);
      expect(after[0].sourceId).toBe(letterDatePassageId(correctedDateLetterId));
      expect(after[0].searchText).toBe(DATE_CORRECTED_TEXT);
      expect(after[0].sourceUpdatedAt.getTime()).toBeGreaterThanOrEqual(
        before!.sourceUpdatedAt.getTime()
      );

      // The OLD day must no longer reach this letter...
      const oldProbe = await search(DATE, senderId);
      expect(lexicallyMatched(oldProbe.body).has(correctedDateLetterId)).toBe(false);
      // ...and the NEW one must, through the lexical arm.
      const newProbe = await search(DATE_CORRECTED_TO, senderId);
      expect(lexicallyMatched(newProbe.body).has(correctedDateLetterId)).toBe(true);
      expect(
        await dateLexicalMatch(correctedDateLetterId, normalizeForQuery(DATE_CORRECTED_TO))
      ).toBe(1);

      // SENDING afterwards must not disturb it: `letterDate` is already set, so the send path
      // preserves the corrected value rather than overwriting it with the send instant.
      const sent = await sendDraft(
        senderId,
        correctedDateLetterId,
        `${SUBJECT_DATE_CORRECTED}-${runId}`
      );
      expect(sent.status).toBe(200);
      const afterSend = await dateRows(correctedDateLetterId);
      expect(afterSend).toHaveLength(1);
      expect(afterSend[0].searchText).toBe(DATE_CORRECTED_TEXT);
    }, 60_000);
    /* ---------------------------------------------------------------------------------------- *
     * 5. CLEARING, SOFT DELETE AND RESTORE  (§8.3, §8.4)
     * ---------------------------------------------------------------------------------------- */
    it('clears a date: exactly that #d passage is pruned, no other family is touched', async () => {
      const before = await indexRows(clearedDateDraftId);
      expect(await dateRows(clearedDateDraftId)).toHaveLength(1);
      expect(before.length).toBeGreaterThan(1);

      const cleared = await patch(`/correspondence/drafts/${clearedDateDraftId}`, senderId).send({
        letterDate: null,
      });
      expect(cleared.status).toBe(200);

      // The date passage is GONE — and it is the only row that went.
      expect(await dateRows(clearedDateDraftId)).toHaveLength(0);
      const after = await indexRows(clearedDateDraftId);
      expect(after).toHaveLength(before.length - 1);
      expect(after.some((row) => /#\d+$/.test(row.sourceId))).toBe(true);

      // A superseded date must not remain searchable: the projection may not claim a value the
      // authoritative row no longer holds.
      const probe = await search(DATE_CLEARED, senderId);
      expect(lexicallyMatched(probe.body).has(clearedDateDraftId)).toBe(false);

      const stored = await corrDb.letter.findUniqueOrThrow({
        where: { id: clearedDateDraftId },
        select: { letterDate: true },
      });
      expect(stored.letterDate).toBeNull();
    });

    it('discards the date passage on soft delete and rebuilds it EXACTLY ONCE on restore', async () => {
      expect(await dateRows(trashedDateDraftId)).toHaveLength(1);

      const removed = await del(`/correspondence/drafts/${trashedDateDraftId}`, senderId);
      expect(removed.status).toBe(200);

      // The trash lifecycle withdrew EVERY passage of the letter, the date among them — nothing is
      // left behind for `authorize` to answer with, and nothing is left for reconciliation to report.
      expect(await dateRows(trashedDateDraftId)).toHaveLength(0);
      expect(await indexRows(trashedDateDraftId)).toHaveLength(0);

      const whileTrashed = await search(DATE_TRASHED, senderId);
      expect(letterResults(whileTrashed.body).map((result) => result.sourceId)).not.toContain(
        trashedDateDraftId
      );

      const trashItem = await core.trashItem.findFirst({
        where: { entityId: trashedDateDraftId, entityType: 'CORRESPONDENCE_DRAFT' },
        select: { id: true },
      });
      expect(trashItem).not.toBeNull();

      const restored = await post(`/trash/${trashItem!.id}/restore`, senderId).send({});
      expect(restored.status).toBe(200);

      const restoredRows = await dateRows(trashedDateDraftId);
      expect(restoredRows).toHaveLength(1);
      expect(restoredRows[0].searchText).toBe('1405 09 05 1405 9 5');

      const afterRestore = await search(DATE_TRASHED, senderId);
      expect(letterResults(afterRestore.body).map((result) => result.sourceId)).toContain(
        trashedDateDraftId
      );

      // ...and it is still only a PARTICIPANT's to find.
      const strangerView = await search(DATE_TRASHED, strangerId);
      expect(letterResults(strangerView.body).map((result) => result.sourceId)).not.toContain(
        trashedDateDraftId
      );
    }, 60_000);
    /* ---------------------------------------------------------------------------------------- *
     * 6. THE REAL TENANT-SCOPED BACKFILL COMMAND  (§7)
     *
     * The command is spawned EXACTLY as documented — `npm run search:backfill:correspondence --
     * --tenant=<uuid> --no-content` — against this cluster, and the pre-Phase-11 input state is
     * manufactured by DELETING the date passages rather than by omitting them at creation, so what
     * follows proves the command CREATES them.
     * ---------------------------------------------------------------------------------------- */
    const contentFamilyCount = async (tenantId: string) =>
      Number(
        (
          await core.$queryRaw<Array<{ n: bigint }>>`
            SELECT count(*)::bigint AS n
            FROM "SearchDocument"
            WHERE "sourceKey" = ${CORRESPONDENCE_LETTER_SEARCH_SOURCE_KEY}
              AND "tenantId" = ${tenantId}
              AND ("sourceId" LIKE '%#c%' OR "sourceId" LIKE '%#a%')
          `
        )[0].n
      );

    it('recreates every MISSING date passage, for the selected tenant and no other', async () => {
      const aDated = [
        dateLetterId,
        nearDateLetterId,
        correctedDateLetterId,
        confidentialDateLetterId,
      ];

      // THE HISTORICAL INPUT STATE: metadata, body and attachment families are all present; the date
      // family is absent, because those letters were indexed before Phase 11 existed.
      await core.$executeRaw`
        DELETE FROM "SearchDocument"
        WHERE "sourceKey" = ${CORRESPONDENCE_LETTER_SEARCH_SOURCE_KEY}
          AND "sourceId" = ANY(${aDated.map((id) => letterDatePassageId(id))})
      `;
      for (const id of aDated) expect(await dateRows(id)).toHaveLength(0);
      expect(await dateRows(undatedDraftId)).toHaveLength(0);

      // Baselines that must NOT move.
      const foreignBefore = await dateRows(foreignDateLetterId);
      expect(foreignBefore[0]?.searchText).toBe(DATE_TEXT);
      const contentBefore = await contentFamilyCount(tenantAId);

      const run = await runOperatorCommand([
        'run',
        'search:backfill:correspondence',
        '--',
        `--tenant=${tenantAId}`,
        '--no-content',
      ]);
      expect(run.code).toBe(0);
      // The command echoed ITS OWN scope, so "which tenant" is evidence rather than an assumption.
      expect(run.stdout).toContain('backfill starting');
      expect(run.stdout).toContain(`tenant=${tenantAId}`);
      expect(run.stdout).toContain('content=false');

      // EVERY eligible dated tenant-A letter has exactly one `#d`, with the right text.
      expect((await dateRows(dateLetterId))[0]?.searchText).toBe(DATE_TEXT);
      expect((await dateRows(nearDateLetterId))[0]?.searchText).toBe(DATE_NEAR_TEXT);
      expect((await dateRows(correctedDateLetterId))[0]?.searchText).toBe(DATE_CORRECTED_TEXT);
      expect((await dateRows(confidentialDateLetterId))[0]?.searchText).toBe(
        '1405 06 15 1405 6 15'
      );

      // An UNDATED letter still has none — the backfill must not invent a date passage.
      expect(await dateRows(undatedDraftId)).toHaveLength(0);
      expect(await dateRows(clearedDateDraftId)).toHaveLength(0);

      // TENANT B IS UNTOUCHED, row for row.
      expect(await dateRows(foreignDateLetterId)).toEqual(foreignBefore);

      // `--no-content` wrote no content or file-name passage.
      expect(await contentFamilyCount(tenantAId)).toBe(contentBefore);
    }, 300_000);

    it('performs NO storage read on the --no-content path (instrumented provider)', async () => {
      const storage = app.get<IStorageProvider>('IStorageProvider');
      const readSpy = jest.spyOn(storage, 'readObject');
      let outcome: Awaited<ReturnType<LetterSearchSourceService['backfill']>>;
      try {
        outcome = await adapter.backfill({ tenantId: tenantAId, extractContent: false });
      } finally {
        readSpy.mockRestore();
      }

      // THE PROOF §4.4 ASKS FOR: the object store was never consulted. `extractContents` is the only
      // code path in this adapter that touches it, and `--no-content` replaces it with
      // `NO_CONTENT_STATES`, so the spy sees nothing while the date family is still written.
      expect(readSpy).not.toHaveBeenCalled();
      expect(outcome.contentIndexed).toBe(0);
      expect(outcome.contentEligible).toBe(0);

      for (const id of [
        dateLetterId,
        nearDateLetterId,
        correctedDateLetterId,
        confidentialDateLetterId,
      ]) {
        expect(await dateRows(id)).toHaveLength(1);
      }
    }, 180_000);
    it('a SECOND real backfill run is IDEMPOTENT: no duplicate row, no stale date', async () => {
      const before = await datePassageCensus(tenantAId);

      const rerun = await runOperatorCommand([
        'run',
        'search:backfill:correspondence',
        '--',
        `--tenant=${tenantAId}`,
        '--no-content',
      ]);
      expect(rerun.code).toBe(0);

      // Same number of rows, same number of letters: an idempotent upsert by passage identity, not an
      // append. A cumulative projection would fail here.
      expect(await datePassageCensus(tenantAId)).toEqual(before);

      for (const id of [
        dateLetterId,
        nearDateLetterId,
        correctedDateLetterId,
        confidentialDateLetterId,
      ]) {
        expect(await dateRows(id)).toHaveLength(1);
      }
      expect(await dateRows(undatedDraftId)).toHaveLength(0);
    }, 300_000);

    /* ---------------------------------------------------------------------------------------- *
     * 7. RECONCILIATION AND INDEPENDENT COUNTS  (§10)
     * ---------------------------------------------------------------------------------------- */
    it('reconciles to ZERO findings on a clean tenant, and raw SQL agrees with it', async () => {
      // Put tenant C into the SAME pre-Phase-11 state, then repair it with the REAL command — so the
      // reconciliation below runs against a genuine post-backfill corpus in a partition nothing else
      // in this suite writes to.
      await core.$executeRaw`
        DELETE FROM "SearchDocument"
        WHERE "sourceKey" = ${CORRESPONDENCE_LETTER_SEARCH_SOURCE_KEY}
          AND "sourceId" = ANY(${[cFirstLetterId, cSecondLetterId].map((id) =>
            letterDatePassageId(id)
          )})
      `;
      expect(await dateRows(cFirstLetterId)).toHaveLength(0);
      expect(await dateRows(cSecondLetterId)).toHaveLength(0);

      const backfillC = await runOperatorCommand([
        'run',
        'search:backfill:correspondence',
        '--',
        `--tenant=${tenantCId}`,
        '--no-content',
      ]);
      expect(backfillC.code).toBe(0);
      expect(backfillC.stdout).toContain(`tenant=${tenantCId}`);

      // ---- INDEPENDENT COUNTS, taken with raw SQL. The reconciler's summary is never trusted alone.
      const eligibleDated = await corrDb.letter.count({
        where: { tenantId: tenantCId, deletedAt: null, letterDate: { not: null } },
      });
      const undated = await corrDb.letter.count({
        where: { tenantId: tenantCId, deletedAt: null, letterDate: null },
      });
      const census = await datePassageCensus(tenantCId);

      expect(eligibleDated).toBe(2);
      expect(undated).toBe(1);
      // The UNDATED draft of this tenant must have no date passage: the census is 2, not 3.
      expect(await dateRows(cUndatedDraftId)).toHaveLength(0);
      // eligible active dated letters  ==  distinct valid date passages  ==  total date passage rows
      expect(census.letters).toBe(eligibleDated);
      expect(census.rows).toBe(eligibleDated);

      // No ORPHAN, no MIS-TENANTED, no SOFT-DELETED and no UNDATED letter may own a date passage.
      const datedLetterIds = (
        await core.$queryRaw<Array<{ letterId: string }>>`
          SELECT DISTINCT split_part("sourceId", '#', 1) AS "letterId"
          FROM "SearchDocument"
          WHERE "sourceKey" = ${CORRESPONDENCE_LETTER_SEARCH_SOURCE_KEY}
            AND "tenantId" = ${tenantCId}
            AND "sourceId" LIKE '%#d'
        `
      ).map((row) => row.letterId);
      const owners = await corrDb.letter.findMany({
        where: { id: { in: datedLetterIds } },
        select: { id: true, tenantId: true, deletedAt: true, letterDate: true },
      });
      expect(owners).toHaveLength(datedLetterIds.length);
      for (const owner of owners) {
        expect(owner.tenantId).toBe(tenantCId);
        expect(owner.deletedAt).toBeNull();
        expect(owner.letterDate).not.toBeNull();
      }

      // ---- THE READ-ONLY RECONCILER, through its real entry point.
      const reconcile = await runOperatorCommand([
        'run',
        'search:reconcile:correspondence',
        '--',
        `--tenant=${tenantCId}`,
      ]);
      expect(reconcile.code).toBe(0);
      expect(reconcile.stdout).toContain('CORRESPONDENCE LETTER SEARCH RECONCILIATION (read-only)');
      expect(reconcile.stdout).toContain('findings          : NONE');
      // The Phase 11 integration reported a NEW finding label; it must not be among the zero.
      expect(reconcile.stdout).not.toContain('missing date passage');
    }, 300_000);
  });
});
