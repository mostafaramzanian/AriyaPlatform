import { ConflictException, Injectable } from '@nestjs/common';
import { FinancialPrismaService } from '../database/financial-prisma.service';
import type { AuditOutboxPayload } from '../check-request/check-request.repository';
import type {
  FinancialConfigurationVersion,
  FinancialDimensionConfiguration,
  FinancialDimensionLevel,
  Prisma,
} from '../../../generated/financial-client';
import { FINANCIAL_SETTINGS_ERROR } from '../settings/settings';
import {
  FINANCIAL_DIMENSION_SCOPE,
  type FinancialDimensionLevelInput,
  type FinancialDimensionPayloadWrite,
  type FinancialDimensionValueInput,
  type FinancialPublishedChartReference,
} from './dimension';

/**
 * FS-2B — THE DIMENSION SLICE: the ONLY writer of the five dimension tables.
 *
 * PROVIDED AND NOT EXPORTED from `FinancialModule`, like the settings and chart repositories: nothing outside
 * this bounded context may read or write `finance_db."FinancialDimension*"`. Controllers hold no repository,
 * and the service above this file is the only caller.
 *
 * EVERY METHOD TAKES `tenantId` FIRST AND PUTS IT IN EVERY `where`. The child relations are COMPOSITE
 * `(tenant_id, parent_id)` keys, so a write naming a foreign tenant's version cannot match a row at all — a
 * cross-tenant `:id` resolves to "not found" rather than to somebody else's configuration, which is the answer
 * the chart and check-request surfaces give for the same reason.
 *
 * THE TRANSACTION BOUNDARIES ARE THE DESIGN, and there are two:
 *   1. CREATE — `MAX(version_number) + 1`, the version row, the payload row, the level identities that must be
 *      MINTED and the level rows that must point at each other (a parent is a row id that does not exist until
 *      its own insert) are ONE act. A partially created ladder would be a version whose structure nobody
 *      stated.
 *   2. REPLACE — a draft's payload and its ladder are replaced wholesale, so the delete and the re-insert must
 *      commit together: between them the version would hold a HALF a ladder, and the ladder's ordinal
 *      uniqueness would refuse the second half of a legal write.
 *
 * AND THE AUDIT ROW IS WRITTEN FIRST, inside the caller's transaction, for the reason `chart.repository.ts`
 * gives: "no audit event for an operation that rolled back" is only falsifiable if the row precedes the
 * statements that can fail.
 */

/** One dimension version loaded WHOLE: the version row, its payload and its ladder, by ordinal. */
export interface FinancialDimensionRecord {
  version: FinancialConfigurationVersion;
  payload: FinancialDimensionConfiguration;
  levels: FinancialDimensionLevel[];
}

/** What a create/replace returns when it succeeded, and `null` when a compare-and-set lost. */
export interface FinancialDimensionWrite<T> {
  result: T;
}

/** The include clause every load uses, so a record has ONE shape whichever route asked for it. */
const DIMENSION_RECORD_INCLUDE = {
  dimensionPayloads: { include: { levels: { orderBy: { ordinal: 'asc' } } } },
} as const satisfies Prisma.FinancialConfigurationVersionInclude;

/**
 * Writes a caller-prepared audit row INSIDE the caller's transaction, and FIRST.
 *
 * `if (outbox)` rather than a nullable column: a caller with nothing to record passes nothing, and the
 * transaction then holds only business writes.
 */
async function writeOutbox(
  tx: Prisma.TransactionClient,
  outbox?: AuditOutboxPayload
): Promise<void> {
  if (!outbox) return;
  await tx.auditOutbox.create({ data: outbox });
}

/**
 * `MAX(version_number) + 1` for the tenant's `ANALYTICAL_DIMENSIONS` scope, read inside the caller's
 * transaction. The number is per SCOPE — a chart v3 and a dimension v3 coexist — and the unique key
 * `FinancialConfigurationVersion_versionNumber_book_key` (ADR-0007 `§P§17-A`: it replaced
 * `FinancialConfigurationVersion_tenantId_scope_versionNumber_key` and is now book-aware) is what makes
 * two concurrent creators a
 * refused write rather than two versions wearing one number.
 */
async function nextVersionNumber(tx: Prisma.TransactionClient, tenantId: string): Promise<number> {
  const current = await tx.financialConfigurationVersion.aggregate({
    where: { tenantId, scope: FINANCIAL_DIMENSION_SCOPE },
    _max: { versionNumber: true },
  });
  return (current._max.versionNumber ?? 0) + 1;
}

/** The unique constraint the partial open-draft index reports, by name, when it refuses a second draft. */
const OPEN_DRAFT_CONSTRAINT = 'FinancialConfigurationVersion_open_draft_key';

/**
 * The COLUMNS `FinancialConfigurationVersion_open_draft_key` covers — the other of the two shapes a real
 * driver reports for it (F5, Stage 3 §10.6).
 *
 * Prisma names a violated unique by its CONSTRAINT when PostgreSQL tells it one, and by its FIELDS when it
 * cannot: against the disposable PostgreSQL of the Stage 3 lab the driver answered the lost draft race with
 * `meta.target = ['tenant_id','scope']` and the message *"Unique constraint failed on the fields:
 * (`tenant_id`,`scope`)"* — the index name appeared nowhere, so the name-only classifier was inert on the very
 * path it exists for and a raw `P2002` escaped as a 500 instead of §6.3's `409`.
 *
 * THAT MEASUREMENT IS PRESERVED AS MEASURED — it was taken against the pre-`§P§17-A` index, which covered
 * two columns. What `§P§17-A` changed is the SET, not the finding: the fallback still has to exist, and the
 * significance of the exact-set rule is unchanged. The current set is four columns and is stated below.
 *
 * READING THOSE COLUMNS AS THIS INDEX IS SOUND RATHER THAN A GUESS, and the reason is the write that produces
 * them: `createDraft` inserts `status = 'DRAFT'`, so the version table's OTHER unique over the same columns —
 * the in-force index — cannot fire (its predicate requires `PUBLISHED`), and the table's remaining unique over
 * these columns is the FIVE-column version-number key. On exactly these four columns, in this transaction,
 * only the open-draft index can refuse.
 */
/**
 * ADR-0007 `§P§17-A` — THE COLUMN SET GREW FROM TWO TO FOUR with
 * `20261115120100_add_book_axis_and_accounting_rule_tables`, and it grew for a reason worth recording:
 * the index was dropped and recreated book-aware with `NULLS NOT DISTINCT`, because a plain unique index
 * treats the Tenant's `(NULL, NULL)` pair as distinct from itself and would have allowed two Tenant
 * versions in force at once.
 *
 * THE ARGUMENT IN THE COMMENT ABOVE STILL HOLDS, ONE COLUMN SET LATER: this write inserts
 * `status = 'DRAFT'`, so `in_force_key` cannot fire (its predicate requires `PUBLISHED`) even though it
 * now covers these SAME four columns; and the version-number key covers FIVE, so it is not this set. On
 * exactly these four columns, in this transaction, only the open-draft index can refuse — which is what
 * makes reading the columns as this index sound rather than a guess.
 */
const OPEN_DRAFT_COLUMNS = ['tenant_id', 'scope', 'book_legal_entity_id', 'book_framework'];

/** The `409` a loser of a create race receives — the same code FS-1's service reports for its pre-check. */
function draftExists(draftId: string | null): ConflictException {
  return new ConflictException({
    statusCode: 409,
    code: FINANCIAL_SETTINGS_ERROR.DRAFT_EXISTS,
    ...(draftId === null ? {} : { draftId }),
    message: 'An open draft already exists for this scope; finish or archive it first.',
  });
}

/**
 * The `409` a write receives when the version it addresses is no longer a `DRAFT` — FS-1's code, because it is
 * FS-1's rule, and the same `status` detail the refusal has always carried.
 *
 * ONE DEFINITION, TWO CALLERS. The service's `assertDraft` refuses a non-draft BEFORE a transaction opens, which
 * is where a caller gets the readable answer; this file refuses it AT THE WRITE, which is where the answer stops
 * being a race — see `replacePayload`. Both must produce the same body, so there is exactly one copy of it: a
 * second literal would let two layers of one rule drift into two contracts.
 */
export function notEditableVersion(status: string): ConflictException {
  return new ConflictException({
    statusCode: 409,
    code: FINANCIAL_SETTINGS_ERROR.NOT_EDITABLE,
    status,
    message: `A ${status} configuration version cannot be edited; a correction is a new version.`,
  });
}

/**
 * True when the driver refused a write because of `open_draft_key` — by NAME or by its COLUMNS, never by
 * guesswork, and never for any OTHER unique.
 *
 * THREE SHAPES ARE RECOGNISED, and each is a shape this project's driver actually produces:
 *
 *   1. the name inside `meta.target`, when it is a string or a one-element array — Prisma's behaviour when
 *      PostgreSQL reports the violating CONSTRAINT (the `constraint` form of its message);
 *   2. the name inside the message, when `meta.target` is absent — the same refusal reaching us through the
 *      nested-cause form;
 *   3. **the columns** `('tenant_id','scope')` as a set — the shape measured against PostgreSQL 15.18 by the
 *      Stage 3 lab (§10.6/F5), where the name is nowhere to be found.
 *
 * ORDER OF CERTAINTY: the name is checked first because a name is the driver TELLING us which index it was. The
 * columns are checked last and only as an EXACT SET, so the three-column unique that shares the same prefix
 * (`…_tenantId_scope_versionNumber_key`, whose target is `['tenant_id','scope','version_number']`) is still
 * left alone. An absent, malformed or unrelated `meta.target` classifies as `false`: an unattributable failure
 * keeps travelling as itself, which is the only behaviour that cannot invent a business refusal.
 */
function isOpenDraftViolation(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const candidate = error as { code?: unknown; meta?: { target?: unknown }; message?: unknown };
  if (candidate.code !== 'P2002') return false;
  const target = candidate.meta?.target;
  const text = Array.isArray(target)
    ? target.join(',')
    : typeof target === 'string'
      ? target
      : typeof candidate.message === 'string'
        ? candidate.message
        : '';
  if (text.includes(OPEN_DRAFT_CONSTRAINT) || text.includes('open_draft')) return true;
  return (
    Array.isArray(target) &&
    target.length === OPEN_DRAFT_COLUMNS.length &&
    [...target].sort().join(',') === [...OPEN_DRAFT_COLUMNS].sort().join(',')
  );
}

@Injectable()
export class FinancialDimensionRepository {
  constructor(private readonly prisma: FinancialPrismaService) {}

  /**
   * One dimension version, loaded whole and tenant-scoped — the read every route and every write's reload goes
   * through. Returns `null` for a foreign tenant's id, for a version of another scope, and for an id that does
   * not exist: the three answers must be INDISTINGUISHABLE, or the error code itself becomes the cross-tenant
   * oracle the isolation design exists to deny.
   *
   * `client` EXISTS FOR CALLERS INSIDE A TRANSACTION, exactly as the chart repository's does: a read that judged
   * a snapshot the write is not committing against would be the time-of-check/time-of-use gap §4.4.2 forbids.
   */
  async loadVersion(
    tenantId: string,
    versionId: string,
    client: Prisma.TransactionClient = this.prisma
  ): Promise<FinancialDimensionRecord | null> {
    return loadVersionTx(client, tenantId, versionId);
  }

  /** The version ROW alone — used where the payload and the ladder would be wasted work. */
  async findVersion(
    tenantId: string,
    versionId: string
  ): Promise<FinancialConfigurationVersion | null> {
    return this.prisma.financialConfigurationVersion.findFirst({
      where: { tenantId, id: versionId, scope: FINANCIAL_DIMENSION_SCOPE },
    });
  }

  /**
   * The tenant's open `ANALYTICAL_DIMENSIONS` draft, or `null`.
   *
   * THE PRE-CHECK IS NOT THE GUARANTEE: the partial unique index `FinancialConfigurationVersion_open_draft_key`
   * (authored in T2, and covering this scope too — the boundary probe found it) is what refuses a second draft
   * under concurrency. This read exists so the ordinary case produces a sentence naming the draft instead of a
   * driver error.
   */
  async findDraft(tenantId: string): Promise<FinancialConfigurationVersion | null> {
    return this.prisma.financialConfigurationVersion.findFirst({
      where: { tenantId, scope: FINANCIAL_DIMENSION_SCOPE, status: 'DRAFT' },
      orderBy: { versionNumber: 'desc' },
    });
  }

  /**
   * Creates an `ANALYTICAL_DIMENSIONS` draft — version, payload, level identities and ladder — in ONE
   * transaction, and returns it loaded whole.
   *
   * WHY THE LADDER IS WRITTEN IN TWO PASSES: a level's `parent_level_id` is the ROW ID of another level of the
   * same version, and that id does not exist until the parent row is inserted. The first pass writes every rung
   * with `parent_level_id = NULL`; the second sets each parent by the ORDINAL the caller stated. One pass would
   * require inventing ids before the engine assigns them, which is how a ladder ends up pointing at rows nobody
   * wrote.
   *
   * IDENTITIES ARE MINTED HERE AND NOWHERE ELSE: a level that states a `levelIdentityId` keeps it (§5.6's clone
   * decision), and a level that states none receives a NEW identity row. §4.5 calls the registry permanent —
   * "nothing in FS-2, FS-3 or FS-4 deletes from them, and no clone inserts into them" — which is exactly what
   * this method respects: it never UPDATES an identity and never deletes one.
   */
  async createDraft(
    tenantId: string,
    createdByUserId: string | null,
    versionId: string,
    payload: FinancialDimensionPayloadWrite,
    outbox?: AuditOutboxPayload
  ): Promise<FinancialDimensionWrite<FinancialDimensionRecord>> {
    try {
      const result = await this.prisma.$transaction(async (tx) => {
        await writeOutbox(tx, outbox);

        const versionNumber = await nextVersionNumber(tx, tenantId);
        await tx.financialConfigurationVersion.create({
          data: {
            id: versionId,
            tenantId,
            scope: FINANCIAL_DIMENSION_SCOPE,
            versionNumber,
            status: 'DRAFT',
            createdByUserId,
            notes: payload.notes,
          },
        });

        const configurationId = await writePayloadRow(tx, tenantId, versionId, payload);
        await writeLadder(
          tx,
          tenantId,
          versionId,
          configurationId,
          payload.levels,
          createdByUserId
        );

        const loaded = await loadVersionTx(tx, tenantId, versionId);
        if (loaded === null)
          throw new Error('the dimension draft vanished inside its own transaction');
        return loaded;
      });
      return { result };
    } catch (error) {
      if (isOpenDraftViolation(error)) throw draftExists(null);
      throw error;
    }
  }

  /**
   * Replaces a DRAFT's payload and ladder, under an optimistic compare-and-set on `updated_at` (§6.3's
   * `FINANCIAL_SETTINGS_VERSION_CONFLICT`) when the caller presents a stamp.
   *
   * ONE TRANSACTION, because a half-replaced ladder is not a state: this version's level rows are deleted and
   * re-inserted inside the same act, so §4.5's ordinal/lookup uniqueness never sees a hybrid. The caller has
   * already run the domain rules over the PROSPECTIVE ladder, so a refusal here is a race, not a rule.
   *
   * THE DRAFT GUARD IS PART OF THE WRITE (FS-2B post-acceptance hardening, F-S5-2a), and it has TWO layers,
   * because a predicate alone is not enough:
   *
   *   1. THE VERSION'S ROW LOCK, taken before any mutation. A lifecycle transition is an `UPDATE` of the version
   *      row, so `SELECT ... FOR UPDATE` makes one WAIT for this write instead of committing beside it — and,
   *      because READ COMMITTED re-reads the row after that wait, the status this transaction then sees is the
   *      committed one. Without the lock, a transition committing while the payload statement is in flight would
   *      leave a payload replaced after the version was validated; with it, the two acts are strictly ordered.
   *   2. THE CONDITIONAL WRITE ITSELF: one `updateMany` whose `where` names the tenant, the version and
   *      `version.status = 'DRAFT'`, so the status is re-checked by the very statement that performs the write.
   *
   * Together they are what makes "valid at the write boundary, immutable afterwards" hold against a lifecycle
   * transition — whichever order the two commit in.
   *
   * THE LOCK PRECEDES EVERY OTHER MUTATION, and its answer is the whole answer: a missing row is `null` and a
   * status that is not `DRAFT` is the typed `409`, built by the SAME function the service's `assertDraft` uses.
   * The refusal THROWS rather than returning, so the audit row this transaction wrote first is rolled back with
   * it: a refused write leaves no event and no half-ladder.
   *
   * `null` MEANS THE VERSION IS NOT THIS TENANT'S, IS NOT A DIMENSION VERSION, OR DOES NOT EXIST — one answer
   * for three causes, as everywhere else in this file.
   */
  async replacePayload(
    tenantId: string,
    versionId: string,
    payload: FinancialDimensionPayloadWrite,
    expectedUpdatedAt: Date | null,
    outbox?: AuditOutboxPayload
  ): Promise<FinancialDimensionWrite<FinancialDimensionRecord> | null> {
    const result = await this.prisma.$transaction(async (tx) => {
      await writeOutbox(tx, outbox);

      const current = await tx.financialConfigurationVersion.findFirst({
        where: { tenantId, id: versionId, scope: FINANCIAL_DIMENSION_SCOPE },
        include: DIMENSION_RECORD_INCLUDE,
      });
      if (current === null) return null;
      if (
        expectedUpdatedAt !== null &&
        current.updatedAt.getTime() !== expectedUpdatedAt.getTime()
      ) {
        throw new ConflictException({
          statusCode: 409,
          code: FINANCIAL_SETTINGS_ERROR.VERSION_CONFLICT,
          expectedUpdatedAt: expectedUpdatedAt.toISOString(),
          actualUpdatedAt: current.updatedAt.toISOString(),
          message:
            'This version changed since you loaded it; reload it and re-apply your edit, or send no stamp to overwrite knowingly.',
        });
      }

      const configuration = current.dimensionPayloads[0];
      if (configuration === undefined) return null;

      /**
       * THE VERSION'S ROW, LOCKED — the ONE raw statement in this file, and the reason it is raw: Prisma has no
       * row-lock primitive, and a lock is the only thing that makes a concurrent `DRAFT -> VALIDATED` transition
       * WAIT for this write rather than commit beside it. The predicate re-reads `status` under that lock, so the
       * answer below is the committed one; `::text` keeps an enum out of the JS comparison, and the casts are
       * explicit because a bound parameter arrives as text.
       */
      const held = await tx.$queryRaw<Array<{ id: string; status: string }>>`
        SELECT "id", "status"::text AS status
          FROM "FinancialConfigurationVersion"
         WHERE "tenant_id" = ${tenantId}
           AND "id" = ${versionId}::uuid
           FOR UPDATE
      `;
      const version = held[0];
      if (version === undefined) return null;
      if (version.status !== 'DRAFT') throw notEditableVersion(version.status);

      /**
       * `(tenant, version)` is the compound unique, so the payload a replace addresses is its own tenant's AND its
       * own version's — and the relation filter states the third fact no unique can: the version it belongs to is
       * STILL A DRAFT. With the row locked above, this statement cannot be overtaken by a transition; it is kept
       * because the guarantee must be visible in the statement that writes, not merely in the transaction around it.
       */
      const guarded = await tx.financialDimensionConfiguration.updateMany({
        where: {
          tenantId,
          versionId,
          version: { is: { status: 'DRAFT' } },
        },
        data: { levelCeiling: payload.levelCeiling, notes: payload.notes },
      });
      if (guarded.count !== 1) {
        /**
         * A zero count now has ONE cause left: the payload row is not there. The status cannot have moved — this
         * transaction holds the version row — so the answer is exactly the one the read above gives for a payload
         * that does not exist.
         */
        return null;
      }

      await tx.financialDimensionLevel.deleteMany({
        where: { tenantId, dimensionConfigurationId: configuration.id },
      });
      await writeLadder(tx, tenantId, versionId, configuration.id, payload.levels, null);

      const loaded = await loadVersionTx(tx, tenantId, versionId);
      if (loaded === null)
        throw new Error('the dimension draft vanished inside its own transaction');
      return loaded;
    });
    return result === null ? null : { result };
  }

  /**
   * The level identities a dimension version DEFINES — §4.7 step 2's second operand.
   *
   * ONE QUERY, tenant-scoped, and it is the dimension side's contribution to a chart rule: the chart's clone may
   * re-pin to a later version "only if every level identity a non-`FORBIDDEN` rule references still exists in it".
   * A hardcoded empty list would have made that condition unanswerable the day rules exist.
   */
  async loadLevelIdentityIds(
    tenantId: string,
    dimensionVersionId: string,
    client: Prisma.TransactionClient = this.prisma
  ): Promise<string[]> {
    const rows = await client.financialDimensionLevel.findMany({
      where: { tenantId, versionId: dimensionVersionId },
      select: { levelIdentityId: true },
      orderBy: { ordinal: 'asc' },
    });
    return [...new Set(rows.map((row) => row.levelIdentityId))];
  }

  /**
   * The VALUES of the level identities a version lists — read-only, and empty in this phase because revision
   * 2.4 documents no route that writes a value (decisions D1/D5). The query is REAL so the report's orphan rule
   * reads authoritative rows rather than a hardcoded `[]`: an empty table is a measurement, not an assumption.
   */
  async loadValuesForIdentities(
    tenantId: string,
    levelIdentityIds: readonly string[],
    client: Prisma.TransactionClient = this.prisma
  ): Promise<FinancialDimensionValueInput[]> {
    if (levelIdentityIds.length === 0) return [];
    const rows = await client.financialDimensionValue.findMany({
      where: { tenantId, levelIdentityId: { in: [...levelIdentityIds] } },
      orderBy: [{ levelIdentityId: 'asc' }, { code: 'asc' }],
    });
    return rows.map((row) => ({
      id: row.id,
      levelIdentityId: row.levelIdentityId,
      code: row.code,
      title: row.title,
      parentValueId: row.parentValueId,
      isActive: row.isActive,
    }));
  }

  /**
   * What PUBLISHED charts pinned to THIS dimension version still reference — §5.4 rows 7 and 10's real input.
   *
   * IT READS TWO TABLES THE CHART OWNS, deliberately rather than by accident: the question is "who depends on
   * this level identity", the answer lives in the rule matrix, and the alternative — a hardcoded empty list — is
   * precisely what decision D4's fail-closed condition forbids. The result is empty in FS-2B for a documented
   * reason (no route writes a rule), and it is empty because the TABLE says so.
   */
  async loadPublishedChartReferences(
    tenantId: string,
    dimensionVersionId: string,
    client: Prisma.TransactionClient = this.prisma
  ): Promise<FinancialPublishedChartReference[]> {
    const rows = await client.financialAccountDimensionRule.findMany({
      where: {
        tenantId,
        dimensionVersionId,
        chartConfiguration: { version: { status: 'PUBLISHED' } },
      },
      select: { dimensionLevel: { select: { levelIdentityId: true } }, requirement: true },
    });
    return rows.map((row) => ({
      levelIdentityId: row.dimensionLevel.levelIdentityId,
      requirement: row.requirement,
    }));
  }
}

/** The one shape a loaded version takes, whichever client asked for it. */
async function loadVersionTx(
  client: Prisma.TransactionClient | FinancialPrismaService,
  tenantId: string,
  versionId: string
): Promise<FinancialDimensionRecord | null> {
  const version = await client.financialConfigurationVersion.findFirst({
    where: { tenantId, id: versionId, scope: FINANCIAL_DIMENSION_SCOPE },
    include: DIMENSION_RECORD_INCLUDE,
  });
  if (version === null) return null;
  const payload = version.dimensionPayloads[0] ?? null;
  if (payload === null) return null;
  return { version, payload, levels: payload.levels };
}

/** Inserts the payload row (1:1 with its version) and returns its id. */
async function writePayloadRow(
  tx: Prisma.TransactionClient,
  tenantId: string,
  versionId: string,
  payload: FinancialDimensionPayloadWrite
): Promise<string> {
  const created = await tx.financialDimensionConfiguration.create({
    data: {
      tenantId,
      versionId,
      levelCeiling: payload.levelCeiling,
      notes: payload.notes,
    },
    select: { id: true },
  });
  return created.id;
}

/**
 * Writes the whole ladder in two passes, minting the identities the caller did not name.
 *
 * THE SECOND PASS SETS PARENTS BY ORDINAL, and an ordinal with no rung is IMPOSSIBLE by then: the service refused
 * it with `FINANCIAL_DIMENSION_HIERARCHY_CONFLICT` before any row existed. Should that stop being true, the pass
 * SKIPS the unknown ordinal rather than guessing — a silent `NULL` parent is visible in the ladder, a wrong
 * parent is not.
 */
async function writeLadder(
  tx: Prisma.TransactionClient,
  tenantId: string,
  versionId: string,
  configurationId: string,
  levels: FinancialDimensionPayloadWrite['levels'],
  createdByUserId: string | null
): Promise<void> {
  const idByOrdinal = new Map<number, string>();
  for (const level of levels) {
    let identityId = level.levelIdentityId ?? null;
    if (identityId === null) {
      const identity = await tx.financialDimensionLevelIdentity.create({
        data: { tenantId, createdByUserId },
        select: { id: true },
      });
      identityId = identity.id;
    }
    const row = await tx.financialDimensionLevel.create({
      data: {
        tenantId,
        dimensionConfigurationId: configurationId,
        versionId,
        levelIdentityId: identityId,
        ordinal: level.ordinal,
        code: level.code,
        title: level.title,
        valueKind: level.valueKind,
        selfHierarchical: level.selfHierarchical === true,
        isActive: level.isActive !== false,
      },
      select: { id: true },
    });
    idByOrdinal.set(level.ordinal, row.id);
  }

  for (const level of levels) {
    const parentOrdinal = level.parentOrdinal ?? null;
    if (parentOrdinal === null) continue;
    const parentId = idByOrdinal.get(parentOrdinal);
    const ownId = idByOrdinal.get(level.ordinal);
    if (parentId === undefined || ownId === undefined) continue;
    await tx.financialDimensionLevel.update({
      /**
       * THE TENANT IS PART OF THE KEY, not a filter around it: `(tenantId, dimensionConfigurationId, id)` is the
       * compound unique T3 authored for the self-referencing parent FK, so the statement can only ever address a
       * rung of THIS tenant's ladder in THIS version. `where: { id }` would have been safe by construction —
       * the id came from a row created in this very transaction — but "safe because of how we got here" is not
       * the same claim as "scoped", and only the second one survives a later reader reusing this helper.
       */
      where: {
        tenantId_dimensionConfigurationId_id: {
          tenantId,
          dimensionConfigurationId: configurationId,
          id: ownId,
        },
      },
      data: { parentLevelId: parentId },
    });
  }
}

/** One level row → the domain's projection, so the service never reads Prisma column names itself. */
export function toLevelInput(row: FinancialDimensionLevel): FinancialDimensionLevelInput {
  return {
    id: row.id,
    levelIdentityId: row.levelIdentityId,
    ordinal: row.ordinal,
    code: row.code,
    title: row.title,
    valueKind: row.valueKind,
    parentLevelId: row.parentLevelId,
    selfHierarchical: row.selfHierarchical,
    isActive: row.isActive,
  };
}
