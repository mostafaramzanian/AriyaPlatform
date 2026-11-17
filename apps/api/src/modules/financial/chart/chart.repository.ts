import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { FinancialPrismaService } from '../database/financial-prisma.service';
import type {
  FinancialConfigurationScope,
  FinancialConfigurationStatus,
} from '../settings/settings';
import { FINANCIAL_SETTINGS_ERROR } from '../settings/settings';
import {
  assertCloneIdentityMapping,
  FINANCIAL_CHART_ERROR,
  FINANCIAL_CHART_SCOPE,
  refuseChartRule,
} from './chart';
import type { AuditOutboxPayload } from '../check-request/check-request.repository';
import type {
  FinancialAccount,
  FinancialAccountTier,
  FinancialChartOfAccountsConfiguration,
  FinancialConfigurationVersion,
  Prisma,
} from '../../../generated/financial-client';

/**
 * FS-2A / C2 — THE CHART OF ACCOUNTS: the ONLY writer of the four chart tables.
 *
 * WHAT THIS FILE IS, AND WHAT IT IS NOT
 * -------------------------------------
 * It is the persistence boundary of the chart aggregate — `FinancialConfigurationVersion`
 * (the `CHART_OF_ACCOUNTS` rows only), `FinancialChartOfAccountsConfiguration`,
 * `FinancialAccountTier` and `FinancialAccount`, plus the `FinancialAccountIdentity` row a
 * NEW account mints. It builds SQL and nothing else: it does not decide a rule, does not
 * know what a tier MEANS, and never re-derives a `codePath`. Every accounting decision
 * arrives here already made by `chart.ts` through the service (`chart.service.ts`), which
 * is why the domain's 20 refusal codes are imported rather than re-invented, and why the
 * only refusals raised in this file are the two RACE re-checks that a pre-write decision
 * cannot cover (a ladder rung or a parent row removed between the service's read and this
 * transaction's write).
 *
 * PROVIDED AND NOT EXPORTED from `FinancialModule`, exactly like `FinancialSettingsRepository`:
 * nothing outside this bounded context can reach `finance_db`'s chart rows.
 *
 * EVERY METHOD TAKES `tenantId` FIRST AND PUTS IT IN EVERY `where` AND EVERY `data`. That is
 * not decoration. The version's children are keyed `(tenant_id, parent_id)`, so a write naming
 * a foreign tenant's version cannot match a row at all; and a READ that forgot the predicate
 * would be the cross-tenant oracle the isolation design exists to deny. A foreign id therefore
 * resolves to "missing", never to another tenant's chart.
 *
 * THE TRANSACTION BOUNDARIES ARE THE DESIGN, and there are exactly six, one per write:
 *   1. CREATE (or CLONE) a draft — `MAX(version_number) + 1`, the payload row, the copied
 *      ladder, the copied accounts and the audit row commit together or not at all. A clone
 *      that half-wrote would be a version whose tree does not match its own payload.
 *   2. REPLACE the payload — the compare-and-set on `updatedAt` and the payload update must be
 *      one act, or a second operator's write could land between the check and the write.
 *   3. WRITE the ladder — deletes and upserts of one ladder are one revision of it.
 *   4. CREATE an account — the identity insert and the account row are one act; an identity
 *      with no account would be a permanent id nothing references.
 *   5. UPDATE an account — the row and its subtree's `codePath` rewrites are one act, or a
 *      reader could see a parent at its new code above children still at the old one.
 *   6. ACTIVATE/DEACTIVATE an account — one row, one audit event, still one transaction
 *      because the audit row must commit with the flip (see below).
 *
 * THE FIVE WRITES THAT MUTATE AN EXISTING VERSION (2..6 ABOVE) TAKE THE VERSION ROW'S LOCK FIRST, and
 * `1.` (create) is the exception that proves the rule — its target row does not exist yet, and
 * `createDraft` says why nothing needs locking there. The other five open their transaction, write the
 * audit row, and then hold the version row with `SELECT ... FOR UPDATE` on the `(tenant, id, scope)`
 * predicate BEFORE any child row is touched; they re-read `status` UNDER that lock and throw
 * `FINANCIAL_SETTINGS_NOT_EDITABLE` — the code the service already answers with — so the whole
 * transaction, audit row included, rolls back. FS-1 (F-001/F-003) and FS-2B each landed the same
 * pattern for the same reason: `assertDraft` in the service judges a version it read a moment ago, and
 * a publish or an archive that commits in between turns a legal edit into a mutation of a certified
 * version. The lock is what makes the two orderings equivalent: whoever takes it SECOND sees the
 * committed status rather than the one the caller read.
 *
 * AND THE LOCK IS NOT MERELY EARLIER THAN A PREDICATE — ON FOUR OF THE FIVE PATHS IT IS THE ONLY
 * STATEMENT-LEVEL GUARD THAT CAN EXIST. `FinancialAccount`, `FinancialAccountTier` and the payload's
 * own `updatedAt` carry no version status, and a rung is addressed by a composite key rather than by
 * the version, so no `where: { status: 'DRAFT' }` can be written on them. Where the schema DOES carry
 * the relation — `...Configuration.version`, and every account's `chartConfiguration.version` — the
 * write repeats `status: 'DRAFT'` in its own predicate, so the guarantee is visible in the statement
 * that mutates and not only in the transaction around it; where it cannot, the lock stands alone and
 * that is stated at the statement rather than left for a reader to discover.
 *
 * THE AUDIT ROW IS WRITTEN FIRST INSIDE THE TRANSACTION, DELIBERATELY. The C2 brief requires
 * "no audit event after a rolled-back operation" to be *proved*, and a proof needs a failure
 * that happens AFTER the audit row exists. Writing the outbox row first makes every later
 * statement in the same transaction — the version insert, the ladder, the accounts — a natural
 * experiment: the lab forces a failure there and asserts the outbox row is gone. The order is
 * unobservable from outside a transaction (nobody sees a row before COMMIT), so it costs
 * nothing and buys a falsifiable test. `FinancialSettingsRepository`
 * writes it last; this file writes it first, and the difference is stated rather than hidden.
 *
 * NO N+1 ANYWHERE. `loadChart` is ONE call with nested includes (the payload, its ladder, its
 * accounts and the resolved pin travel with the version row), so structural reporting costs the
 * same round trips whether the chart holds ten accounts or two thousand. `listChartVersions` counts
 * accounts with Prisma's `_count` instead of one query per version.
 */

/** One chart version, loaded WHOLE: the version row, its payload, its ladder, its accounts and its pin. */
export interface FinancialChartRecord {
  version: FinancialConfigurationVersion;
  payload: FinancialChartOfAccountsConfiguration;
  tiers: FinancialAccountTier[];
  accounts: FinancialAccount[];
  /**
   * The RESOLVED pin row, or `null`. `null` covers both "the draft states no pin" and "the stored id
   * resolves to nothing" — the distinction is the DOMAIN's (`checkDimensionPin` reports the two with
   * different codes), and this file must not blur it, so the caller always receives the STORED id as
   * well (`payload.dimensionVersionId`) and can tell the two apart.
   */
  pin: FinancialConfigurationVersion | null;
  /**
   * FS-2B — WHETHER THE PINNED VERSION CARRIES A DIMENSION PAYLOAD (§4.6 rule 4), resolved ONCE with the record.
   *
   * FS-2A HAD NO SUCH FIELD AND NO SUCH FACT: the payload table did not exist, so the answer was a constant
   * `false` and every chart was refused. Carrying it here — rather than re-querying it in the three places that
   * need it — keeps the read count of a report unchanged, and keeps the fact NEXT TO the pin it describes: one
   * version id, one payload answer, no room for the two to disagree.
   *
   * `false` when there is no pin at all: an absent pin is a different refusal (`..._PIN_REQUIRED`), and this field
   * answers only the question the pin's own existence raises.
   */
  pinHasDimensionPayload: boolean;
}

/** One row of the version list — the list route's projection, without loading a single account row. */
export interface FinancialChartVersionSummary {
  version: FinancialConfigurationVersion;
  payload: FinancialChartOfAccountsConfiguration | null;
  accountCount: number;
  tierCount: number;
}

/** The outcome of any write: the reloaded chart, a vanished row, or a stale compare-and-set. */
export type FinancialChartWrite<T> =
  { status: 'written'; value: T } | { status: 'missing' } | { status: 'conflict' };

/** The payload fields a caller may state — `dimensionVersionId` is the PIN (§5.8), decided by the service. */
export interface FinancialChartPayloadWrite {
  title: string;
  description: string | null;
  tierCount: number;
  separator: string;
  dimensionVersionId: string | null;
  notes: string | null;
}

/** One rung as a caller states it. `id` is NOT accepted: a rung is identified by its ordinal. */
export interface FinancialChartLadderWrite {
  ordinal: number;
  code: string;
  title: string;
  codeLength: number;
  isPostingCapable: boolean;
}

/** `DEBIT` or `CREDIT` — the schema's two natures, aliased here so this file names them once. */
export type FinancialAccountNatureValue = 'DEBIT' | 'CREDIT';

/** A NEW account, with every domain decision already made by `chart.ts` through the service. */
export interface FinancialChartAccountWriteInput {
  /**
   * The ROW id, minted by the service. It is passed IN rather than generated here for one reason: the
   * service computed the parent link and the `codePath` from an in-memory plan, and a plan whose ids the
   * database then re-invents is a plan nobody can verify after the fact.
   */
  accountId: string;
  /** The new IDENTITY's id — `FinancialAccountIdentity.id`, minted by the service so C1 judged the id stored. */
  stableId: string;
  /** The tier ORDINAL the service derived from the parent chain (§4.3 row 2 — never client-stated). */
  tierOrdinal: number;
  /** The parent's stable identity, or `null` for a tier-1 account. */
  parentStableId: string | null;
  code: string;
  title: string;
  codePath: string;
  nature: FinancialAccountNatureValue;
  isPosting: boolean;
  isControl: boolean;
  isAggregate: boolean;
  notes: string | null;
}

/** The mutable half of an account, plus the `codePath` decisions the service computed with `chart.ts`. */
export interface FinancialChartAccountPatch {
  code?: string;
  title?: string;
  parentStableId?: string | null;
  nature?: FinancialAccountNatureValue;
  isPosting?: boolean;
  isControl?: boolean;
  isAggregate?: boolean;
  notes?: string | null;
  /** The moved account's own new path; omitted when its code did not change. */
  codePath?: string;
  /**
   * `codePath` for every DESCENDANT whose path moved, keyed by stable identity. The service computes
   * each one by walking the prospective tree with `resolveAccountChain`/`buildCodePath`; this file
   * only writes them.
   */
  descendantCodePaths?: Readonly<Record<string, string>>;
}

/** The clone decision the service takes: which version is cloned, and the path each clone keeps. */
export interface FinancialChartClonePlan {
  /** The version being cloned — recorded as `supersededById` and re-read INSIDE the transaction. */
  sourceVersionId: string;
  /**
   * The `codePath` each cloned account is written with, keyed by its stable identity, computed by the
   * service from the source tree with `buildCodePath` (§4.7 step 5: "computed in memory").
   */
  codePathByStableId: Readonly<Record<string, string>>;
}

/**
 * The include that loads a chart version whole — ONE call, never a query per account.
 *
 * `satisfies` rather than `as const`: the ladder and the account list are ORDER BY lists, and a
 * readonly array cannot satisfy Prisma's mutable `orderBy` input. The literal `'asc'` values stay
 * literal, so the include is still checked against the client's own generated type.
 */
const CHART_RECORD_INCLUDE = {
  chartPayloads: {
    include: {
      tiers: { orderBy: { ordinal: 'asc' } },
      accounts: { orderBy: [{ code: 'asc' }, { id: 'asc' }] },
      pinnedDimensionVersion: true,
    },
  },
} satisfies Prisma.FinancialConfigurationVersionInclude;

/* ------------------------------------------------------------------------------------------------
 * Writing — the helpers every transaction shares
 * ---------------------------------------------------------------------------------------------- */

/**
 * Writes the caller's prepared audit row INSIDE the caller's transaction, and FIRST.
 *
 * THE POSITION IS A TEST, NOT A PREFERENCE. "No audit event for an operation that rolled back" is a
 * claim that has to be falsifiable, and the only way to make it so is to place the row before the
 * statements that can fail: the C2 lab then forces a real failure (a second open draft, a colliding
 * code) and asserts the outbox row is gone with the rest. Written last — the order
 * `FinancialSettingsRepository` uses — the audit row would be the statement the failing write never
 * reached, and the property would be untested by construction.
 *
 * `if (outbox)` rather than a nullable column: a caller with nothing to record passes nothing, and
 * the transaction then holds only business writes — the shape `CheckRequestRepository` uses for its
 * optional payload.
 */
async function writeOutbox(
  tx: Prisma.TransactionClient,
  outbox?: AuditOutboxPayload
): Promise<void> {
  if (!outbox) return;
  await tx.auditOutbox.create({ data: outbox });
}

/**
 * THE VERSION'S ROW, LOCKED — the second statement of every write that mutates an existing version, and
 * the ONE raw statement in this file. Prisma has no row-lock primitive, so a lock cannot be expressed in
 * the client's own vocabulary; `::text` on `status` keeps an enum out of the JS comparison, and `::text`
 * on `scope` compares the scope without naming the enum type, because a bound parameter arrives as text.
 *
 * WHY A LOCK AND NOT A PREDICATE. `WHERE status = 'DRAFT'` refuses a version that is ALREADY certified;
 * it cannot refuse one that a concurrent publish is ABOUT to certify, because the two transactions would
 * touch different rows — the version and its children — and never meet. The lock makes them meet:
 * `FinancialSettingsRepository.publish` and `stampTransition` take this same row first (FS-1, F-001/F-003),
 * so one of the two WAITS, and the one that waits re-reads the COMMITTED status below.
 *
 * THE SCOPE IS IN THE PREDICATE ON PURPOSE. A `FISCAL_CALENDAR` or `ANALYTICAL_DIMENSIONS` id handed to a
 * chart write must resolve to the same "missing" that a foreign or an absent id does; without the scope
 * this statement would lock a dimension version and then report ITS status, which is the cross-scope
 * oracle the isolation design exists to deny.
 *
 * `undefined` MEANS "NO ROW OF THIS TENANT, THIS SCOPE, THIS ID" — one answer for a foreign id, an absent
 * id and a wrong-scope id, so a probe learns nothing from which of the three it was.
 */
async function lockVersion(
  tx: Prisma.TransactionClient,
  tenantId: string,
  versionId: string
): Promise<{ id: string; status: string } | undefined> {
  const held = await tx.$queryRaw<Array<{ id: string; status: string }>>`
    SELECT "id", "status"::text AS status
      FROM "FinancialConfigurationVersion"
     WHERE "tenant_id" = ${tenantId}
       AND "id" = ${versionId}::uuid
       AND "scope"::text = ${FINANCIAL_CHART_SCOPE}
       FOR UPDATE
  `;
  return held[0];
}

/**
 * THE LOCK ABOVE PLUS THE DRAFT RE-CHECK — the ONE opening every write that mutates an existing version
 * shares, so no path can take the lock without asking the question the lock exists for. `false` is the
 * file's existing `{ status: 'missing' }`; a non-DRAFT version THROWS, because a returned status would
 * commit the audit row of an operation that never happened.
 */
async function holdDraftVersion(
  tx: Prisma.TransactionClient,
  tenantId: string,
  versionId: string
): Promise<boolean> {
  const held = await lockVersion(tx, tenantId, versionId);
  if (held === undefined) return false;
  if (held.status !== 'DRAFT') throw notEditableVersion(held.status);
  return true;
}

/**
 * `MAX(version_number) + 1` for the tenant's CHART_OF_ACCOUNTS scope, read inside the caller's
 * transaction.
 *
 * WHY NOT A SEQUENCE, and why the number is per SCOPE: an `ENTITY_SETTINGS` v3 and a
 * `CHART_OF_ACCOUNTS` v3 coexist and both are "version 3" — the same reason
 * `settings.repository.ts` gives. The read and the insert share one transaction, and the unique key
 * `FinancialConfigurationVersion_tenantId_scope_versionNumber_key` is what makes two concurrent
 * creators a REFUSED write rather than two versions wearing one number.
 */
async function nextChartVersionNumber(
  tx: Prisma.TransactionClient,
  tenantId: string
): Promise<number> {
  const aggregate = await tx.financialConfigurationVersion.aggregate({
    where: { tenantId, scope: FINANCIAL_CHART_SCOPE },
    _max: { versionNumber: true },
  });
  return (aggregate._max.versionNumber ?? 0) + 1;
}

/**
 * Loads a chart version whole inside a transaction client — the ONE reader both the read paths and
 * every write's reload go through, so a write returns exactly what a later GET would return.
 *
 * `chartPayloads[0] ?? null`: the relation is a LIST because the FK is the 3-column
 * `(tenant_id, version_id, version_scope)` pair that makes a wrong-scope payload unrepresentable,
 * and Prisma cannot know a composite FK is 1:1. `@@unique([tenantId, versionId])` makes a second
 * element impossible — this code takes the only one there is.
 */
async function loadChartTx(
  tx: Prisma.TransactionClient,
  tenantId: string,
  versionId: string
): Promise<FinancialChartRecord | null> {
  const version = await tx.financialConfigurationVersion.findFirst({
    where: { tenantId, id: versionId, scope: FINANCIAL_CHART_SCOPE },
    include: CHART_RECORD_INCLUDE,
  });
  if (!version) return null;

  const payload = version.chartPayloads[0] ?? null;
  if (!payload) return null;

  // §4.6 rule 4's second half, read ONCE here: does the pinned version carry a dimension payload? An unpinned
  // draft asks nothing, so the query is skipped and the field is `false` — the refusal that matters in that case
  // is `..._PIN_REQUIRED`, which `checkDimensionPin` reports first.
  const pinHasDimensionPayload =
    payload.dimensionVersionId === null
      ? false
      : (await tx.financialDimensionConfiguration.findFirst({
          where: { tenantId, versionId: payload.dimensionVersionId },
          select: { id: true },
        })) !== null;

  return {
    version,
    payload,
    tiers: payload.tiers,
    accounts: payload.accounts,
    pin: payload.pinnedDimensionVersion,
    pinHasDimensionPayload,
  };
}

/* ------------------------------------------------------------------------------------------------
 * Constraint violations, translated by NAME rather than by hope
 * ---------------------------------------------------------------------------------------------- */

/** What the driver said about a `P2002`: which model, which columns, which constraint — as reported. */
interface UniqueViolation {
  model: string | null;
  columns: readonly string[] | null;
  constraint: string | null;
}

/**
 * Reads a `P2002` the way the ENGINE reported it, not the way this file wishes it had.
 *
 * THREE THINGS ARE PARSED, and each earns its place:
 *   * the CONSTRAINT name, when Prisma names one — the only form available for a HAND-WRITTEN index such
 *     as T2's partial open-draft key, which `schema.prisma` cannot express;
 *   * `meta.modelName` and the COLUMNS, when Prisma names fields — the form it produces for an index that
 *     IS modelled;
 *   * the message's own field list, as a last resort.
 *
 * WHY THE MODEL MATTERS AND THE COLUMNS ALONE DO NOT: `FinancialAccountTier` and `FinancialAccount` both
 * carry a unique `(tenant_id, chart_configuration_id, code)` index, so a column set alone is AMBIGUOUS
 * between "two rungs with the same code" and "two accounts with the same code" — two different refusals.
 * Without a model name such a violation is UNATTRIBUTABLE, and this file rethrows it rather than picking
 * one of the two and being wrong half the time.
 */
function uniqueViolationOf(error: unknown): UniqueViolation | null {
  if (typeof error !== 'object' || error === null) return null;
  const candidate = error as {
    code?: unknown;
    meta?: { target?: unknown; modelName?: unknown };
    message?: unknown;
  };
  if (candidate.code !== 'P2002') return null;

  const target = candidate.meta?.target;
  const modelName = candidate.meta?.modelName;
  const message = typeof candidate.message === 'string' ? candidate.message : '';
  const byConstraint = /constraint: `([^`]+)`/.exec(message);
  const byFields = /fields: \(`?([^`)]+)`?\)/.exec(message);

  const fromTarget = Array.isArray(target) ? target.map((value) => String(value)) : null;
  const fromMessage =
    byFields === null
      ? null
      : byFields[1].split(',').map((value) => value.replace(/[`'"]/g, '').trim());

  return {
    model: typeof modelName === 'string' ? modelName : null,
    columns: fromTarget ?? fromMessage,
    constraint: byConstraint === null ? null : byConstraint[1],
  };
}

/** `FINANCIAL_SETTINGS_DRAFT_EXISTS` — the one-open-draft-per-(tenant, scope) rule of §6.3. */
function draftExists(): never {
  throw new ConflictException({
    statusCode: 409,
    code: FINANCIAL_SETTINGS_ERROR.DRAFT_EXISTS,
    scope: FINANCIAL_CHART_SCOPE,
    message:
      'This tenant already has an open draft of the chart of accounts. One draft per scope is open at a time: continue editing it, or publish or archive it first.',
  });
}

/**
 * The `409` a write receives when the version it addresses is no longer a `DRAFT` — FS-1's code, because it
 * is FS-1's rule, and the same `status` detail the refusal has always carried.
 *
 * ONE DEFINITION, TWO CALLERS. The service's `assertDraft` refuses a non-draft BEFORE a transaction opens,
 * which is where a caller gets the readable answer; this file refuses it AT THE WRITE, which is where the
 * answer stops being a race — see `holdDraftVersion`. Both must produce the same body, so there is exactly
 * one copy of it, and the sentence below is the chart's own, moved here VERBATIM from `chart.service.ts`:
 * a second literal would let two layers of one rule drift into two contracts.
 */
export function notEditableVersion(status: string): ConflictException {
  return new ConflictException({
    statusCode: 409,
    code: FINANCIAL_SETTINGS_ERROR.NOT_EDITABLE,
    status,
    message: 'Only a DRAFT chart version can be edited; a correction is a new version.',
  });
}

/** What one unique index means. `columns` is compared as a SET — an index's column order is not a fact. */
interface UniqueWriteMeaning {
  constraint: string;
  columns: readonly string[];
  refuse: () => never;
}

/**
 * The table. Every entry names an index that EXISTS in `prisma/financial/schema.prisma` or in T2's
 * hand-written tail — none is speculative, and the C2 lab exercises each one it can reach.
 */
const UNIQUE_WRITES: readonly UniqueWriteMeaning[] = [
  {
    // Two creators computed the same next number: the version key refused the loser.
    // ADR-0007 `§P§17-A` — the key is book-aware now (`…_versionNumber_book_key`, five columns); the
    // old name no longer exists in the database, and an unmatched name here would make a lost create
    // race an unattributed 500 instead of `draftExists`.
    constraint: 'FinancialConfigurationVersion_versionNumber_book_key',
    columns: ['scope', 'tenant_id', 'version_number', 'book_legal_entity_id', 'book_framework'],
    refuse: draftExists,
  },
  {
    // The HAND-WRITTEN partial index of T2: `(tenant_id, scope) WHERE status = 'DRAFT'` — recreated
    // book-aware by `§P§17-A`, so the column set the driver reports has four members, not two.
    constraint: 'FinancialConfigurationVersion_open_draft_key',
    columns: ['scope', 'tenant_id', 'book_legal_entity_id', 'book_framework'],
    refuse: draftExists,
  },
  {
    // One payload per version, so this can only come from two racing creates of the SAME version.
    constraint: 'FinancialChartConfig_tenantId_versionId_key',
    columns: ['tenant_id', 'version_id'],
    refuse: draftExists,
  },
  {
    // «two rungs in one slot». The ladder is wrong, and `..._TIER_INVALID` is the domain's code for a
    // ladder a database can state too.
    constraint: 'FinancialAccountTier_tenantId_chartConfigId_ordinal_key',
    columns: ['chart_configuration_id', 'ordinal', 'tenant_id'],
    refuse: () =>
      refuseChartRule({
        code: FINANCIAL_CHART_ERROR.TIER_INVALID,
        message:
          'Another rung already occupies this ordinal in this chart version; ordinals are contiguous from 1 and each occurs once.',
      }),
  },
  {
    // «two rungs with the same name-code».
    constraint: 'FinancialAccountTier_tenantId_chartConfigId_code_key',
    columns: ['chart_configuration_id', 'code', 'tenant_id'],
    refuse: () =>
      refuseChartRule({
        code: FINANCIAL_CHART_ERROR.TIER_INVALID,
        message: 'Another rung of this chart version already carries this code.',
      }),
  },
  {
    // §6.3: the duplicate-code race, mapped rather than leaked as a driver message.
    constraint: 'FinancialAccount_tenantId_chartConfigId_code_key',
    columns: ['chart_configuration_id', 'code', 'tenant_id'],
    refuse: () =>
      refuseChartRule({
        code: FINANCIAL_CHART_ERROR.CODE_DUPLICATE,
        message:
          'Another account of this chart version already carries this code; codes are unique inside one version.',
      }),
  },
  {
    // §4.3 row 13, as the database states it.
    constraint: 'FinancialAccount_tenantId_chartConfigId_accountIdentityId_key',
    columns: ['account_identity_id', 'chart_configuration_id', 'tenant_id'],
    refuse: () =>
      refuseChartRule({
        code: FINANCIAL_CHART_ERROR.ACCOUNT_DUPLICATE,
        message:
          'This account identity already has a record in this chart version; one identity appears at most once per version.',
      }),
  },
  {
    // The identity table's own key. A MINT that collided means the id already exists, and a clone that
    // mints an identity at all is refused with `..._IDENTITY_REQUIRED` (§4.3 row 12) — the same code,
    // because it is the same mistake seen from the database's side.
    constraint: 'FinancialAccountIdentity_tenantId_id_key',
    columns: ['id', 'tenant_id'],
    refuse: () =>
      refuseChartRule({
        code: FINANCIAL_CHART_ERROR.IDENTITY_REQUIRED,
        message:
          'This account identity already exists. A clone maps every account onto the identity it already has and mints none.',
      }),
  },
];

/**
 * Turns a constraint violation into the typed refusal a client branches on — or RETHROWS IT UNCHANGED.
 *
 * TWO WAYS TO ATTRIBUTE ONE, in this order:
 *   1. BY NAME — `violation.constraint === meaning.constraint`. This is the only form a hand-written index
 *      (T2's partial open-draft key) can produce, and the strongest one: the name is the index's identity.
 *   2. BY MODEL + COLUMNS — when the engine names fields instead. The MODEL comes from the constraint's
 *      own name (`FinancialAccount_…` lives on `FinancialAccount`), which is the convention every name in
 *      `schema.prisma` and in T2's migration follows; the C2 lab prints the real constraint names so the
 *      convention is checked against the database rather than assumed. Without a model the column set is
 *      ambiguous — two tables share `(tenant_id, chart_configuration_id, code)` — and an ambiguous
 *      violation is NOT attributed.
 *
 * THE FALLBACK IS THE DESIGN, not laziness: an unattributable unique violation is not relabelled into
 * whichever code seems closest. Inventing a code for an index nobody declared is precisely the class of
 * statement this project removes, and rethrowing keeps the driver's own words — and the constraint name
 * the person fixing it needs — in front of the caller.
 */
function translateWriteError(error: unknown): never {
  const violation = uniqueViolationOf(error);
  if (violation === null) throw error;

  const columns = violation.columns === null ? null : [...violation.columns].sort().join(',');
  for (const meaning of UNIQUE_WRITES) {
    const named = violation.constraint === meaning.constraint;
    const attributed =
      violation.model !== null &&
      violation.model === modelOfConstraint(meaning.constraint) &&
      columns !== null &&
      columns === meaning.columns.join(',');
    if (named || attributed) meaning.refuse();
  }
  throw error;
}

/**
 * The model a constraint belongs to, read from the constraint's own name.
 *
 * Prisma names every constraint `Model_<columns>_key` (`FinancialAccount_tenantId_chartConfigId_code_key`),
 * and `schema.prisma` pins those names with `map:` so they cannot drift from the database's. This is
 * therefore a reading of the naming convention the schema already enforces — not a guess about SQL.
 */
function modelOfConstraint(constraint: string): string {
  const separator = constraint.indexOf('_');
  return separator === -1 ? constraint : constraint.slice(0, separator);
}

/* ------------------------------------------------------------------------------------------------
 * The repository
 * ---------------------------------------------------------------------------------------------- */

/**
 * The pin as the domain's `FinancialChartPinInput` needs it — resolved, never inferred.
 *
 * `hasDimensionPayload` WAS A CONSTANT IN FS-2A (`FINANCIAL_DIMENSION_PAYLOAD_EXISTS = false`) AND IS A
 * MEASUREMENT NOW. FS-2A called that constant "a MEASUREMENT OF THE SCHEMA rather than a feature flag", and it
 * was right: `FinancialChartOfAccountsConfiguration.dimensionVersionId` must name an `ANALYTICAL_DIMENSIONS`
 * version that CARRIES a dimension configuration (§4.6 rule 4), FS-2B's payload table did not exist, so there
 * was no row to query and therefore no pin that could be legal — which is why a chart draft was created
 * unpinned, why `validate` refused it, and why FS-2A could not certify a chart (§5.8, §6.1).
 *
 * FS-2B landed, and `resolveDimensionVersion` below IS the lookup the old comment promised ("this constant is
 * replaced by the lookup it stands for"). Every call site kept its shape: the field became a `boolean` read off
 * the resolved record, and `checkDimensionPin` — which already distinguished "no payload" from "not published" —
 * did not need a single character changed.
 */
export interface FinancialChartPinRecord {
  versionId: string;
  tenantId: string;
  scope: FinancialConfigurationScope;
  status: FinancialConfigurationStatus;
  hasDimensionPayload: boolean;
}

@Injectable()
export class FinancialChartRepository {
  constructor(private readonly prisma: FinancialPrismaService) {}

  /**
   * One chart version, loaded whole and tenant-scoped — the read every route and every write's
   * reload goes through. Returns `null` for a foreign tenant's id, for a non-chart version, and for
   * an id that does not exist: the three answers must be INDISTINGUISHABLE, or the error code itself
   * becomes the cross-tenant oracle the isolation design exists to deny.
   *
   * FS-2A / C4 — `client` EXISTS SO THE CERTIFICATION GATE CAN READ INSIDE SOMEBODY ELSE'S
   * TRANSACTION. `FinancialSettingsRepository.publish` runs the chart's §4.4.2 gate as its first
   * statement and hands the gate that transaction's client; every read the gate makes must travel
   * through it, or the gate would judge a snapshot the publish is not committing against — exactly
   * the time-of-check/time-of-use gap §4.4.2 forbids. The default is this repository's own client,
   * so every pre-existing call site is unchanged, and the SQL is one function (`loadChartTx`)
   * whichever client arrives.
   */
  async loadChart(
    tenantId: string,
    versionId: string,
    client: Prisma.TransactionClient = this.prisma
  ): Promise<FinancialChartRecord | null> {
    return loadChartTx(client, tenantId, versionId);
  }

  /** The version ROW alone — used where the payload would be wasted work (existence, scope, status). */
  async findVersion(
    tenantId: string,
    versionId: string
  ): Promise<FinancialConfigurationVersion | null> {
    return this.prisma.financialConfigurationVersion.findFirst({
      where: { tenantId, id: versionId, scope: FINANCIAL_CHART_SCOPE },
    });
  }

  /**
   * Every chart version of the tenant, newest first.
   *
   * ONE QUERY, WHATEVER THE NUMBER OF VERSIONS: the account and tier counts travel as Prisma's
   * `_count` inside the same statement, instead of a count query per version (the N+1 a list route
   * invites). `versionNumber` alone orders it: the key
   * `(tenant_id, scope, version_number)` makes ties impossible, so the order is total without a
   * secondary sort that would only decorate it.
   */
  async listChartVersions(
    tenantId: string,
    filter: { status?: FinancialConfigurationStatus } = {}
  ): Promise<FinancialChartVersionSummary[]> {
    const rows = await this.prisma.financialConfigurationVersion.findMany({
      where: {
        tenantId,
        scope: FINANCIAL_CHART_SCOPE,
        ...(filter.status === undefined ? {} : { status: filter.status }),
      },
      include: {
        chartPayloads: {
          select: {
            id: true,
            tenantId: true,
            versionId: true,
            versionScope: true,
            title: true,
            description: true,
            tierCount: true,
            separator: true,
            dimensionVersionId: true,
            dimensionScope: true,
            notes: true,
            createdAt: true,
            updatedAt: true,
            _count: { select: { accounts: true, tiers: true } },
          },
        },
      },
      orderBy: { versionNumber: 'desc' },
    });

    return rows.map((row) => {
      const payload = row.chartPayloads[0] ?? null;
      return {
        version: row,
        payload,
        accountCount: payload?._count.accounts ?? 0,
        tierCount: payload?._count.tiers ?? 0,
      };
    });
  }

  /**
   * The version a PIN names, resolved tenant-scoped, in the shape the domain reads.
   *
   * NOT FILTERED BY SCOPE, deliberately: a pin that names a `FISCAL_CALENDAR` version must be
   * REFUSED by the domain (`FINANCIAL_CHART_DIMENSION_VERSION_INVALID`), and a query that filtered
   * `scope = 'ANALYTICAL_DIMENSIONS'` would instead report "no such version" — the same refusal with
   * a message that hides what actually happened. The scope travels to the rule, and the rule decides.
   */
  async resolveDimensionVersion(
    tenantId: string,
    dimensionVersionId: string,
    client: Prisma.TransactionClient = this.prisma
  ): Promise<FinancialChartPinRecord | null> {
    const version = await client.financialConfigurationVersion.findFirst({
      where: { tenantId, id: dimensionVersionId },
      select: { id: true, tenantId: true, scope: true, status: true },
    });
    if (!version) return null;

    // THE LOOKUP FS-2A'S CONSTANT STOOD FOR (§4.6 rule 4). It reads through the CALLER'S CLIENT, so the publish
    // gate — which runs as the first statement of the publish transaction — judges the same snapshot the publish
    // commits against, rather than the state a moment earlier on another connection.
    const payload = await client.financialDimensionConfiguration.findFirst({
      where: { tenantId, versionId: version.id },
      select: { id: true },
    });

    return {
      versionId: version.id,
      tenantId: version.tenantId,
      scope: version.scope,
      status: version.status,
      hasDimensionPayload: payload !== null,
    };
  }

  /**
   * The level identities THIS chart version's rules reference — §4.7 step 2's first operand, read from the chart's
   * OWN table (a rule row belongs to a chart version, which is why this method needs no dimension read at all).
   *
   * IT IS EMPTY IN FS-2B FOR A DOCUMENTED REASON: revision 2.4 documents no route that writes a rule (decision
   * D5), so the matrix is empty and the compatibility check is vacuously satisfied. A HARDCODED `[]` WOULD HAVE
   * LOOKED IDENTICAL AND BEEN WRONG — the day a later phase writes rules, this query starts answering and the
   * check starts refusing, with no edit here.
   */
  async loadRuleLevelIdentityIds(
    tenantId: string,
    chartConfigurationId: string,
    client: Prisma.TransactionClient = this.prisma
  ): Promise<string[]> {
    const rows = await client.financialAccountDimensionRule.findMany({
      where: { tenantId, chartConfigurationId, requirement: { not: 'FORBIDDEN' } },
      select: { dimensionLevel: { select: { levelIdentityId: true } } },
    });
    return [...new Set(rows.map((row) => row.dimensionLevel.levelIdentityId))];
  }

  /**
   * Creates a `CHART_OF_ACCOUNTS` draft — as a CLONE of another version when a plan is supplied — in
   * ONE transaction, and returns it loaded whole.
   *
   * THE TRANSACTION IS THE CONTRACT (§4.7, "Either all records are committed or none are", and no
   * manual cleanup): the version row, its payload, the copied ladder, the copied accounts and the
   * audit row are one act. The open-draft partial index is what makes the loser of a race fail
   * LOUDLY — and because the audit row is written first, a failure here is also the lab's proof that
   * a rolled-back operation leaves no audit event behind.
   *
   * WHY THE SOURCE IS READ INSIDE THE TRANSACTION, AND WHY NO `FOR UPDATE`: §4.7 step 1 asks for a
   * locked read. This repository does the read inside the transaction and takes no row lock, and the
   * reason is a fact about what C2 may clone: the service clones a PUBLISHED version only, and a
   * published chart's payload, ladder and accounts are immutable (`assertDraft` on every write path —
   * FS-1's rule, and this service's). A read that cannot be racing cannot need a lock. If a later
   * phase allows cloning a DRAFT, a lock becomes necessary and this comment is where it says so.
   */
  async createDraft(
    tenantId: string,
    createdByUserId: string | null,
    versionId: string,
    payload: FinancialChartPayloadWrite,
    clone: FinancialChartClonePlan | null,
    outbox?: AuditOutboxPayload
  ): Promise<FinancialChartWrite<FinancialChartRecord>> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        await writeOutbox(tx, outbox);

        const versionNumber = await nextChartVersionNumber(tx, tenantId);
        const version = await tx.financialConfigurationVersion.create({
          data: {
            id: versionId,
            tenantId,
            scope: FINANCIAL_CHART_SCOPE,
            versionNumber,
            status: 'DRAFT',
            notes: payload.notes,
            createdByUserId,
            ...(clone === null ? {} : { supersededById: clone.sourceVersionId }),
          },
          select: { id: true },
        });

        const configuration = await tx.financialChartOfAccountsConfiguration.create({
          data: {
            tenantId,
            versionId: version.id,
            title: payload.title,
            description: payload.description,
            tierCount: payload.tierCount,
            separator: payload.separator,
            dimensionVersionId: payload.dimensionVersionId,
            notes: payload.notes,
          },
          select: { id: true },
        });

        if (clone !== null) {
          await this.cloneInto(tx, tenantId, configuration.id, clone);
        }

        const record = await loadChartTx(tx, tenantId, version.id);
        return record === null ? { status: 'missing' } : { status: 'written', value: record };
      });
    } catch (error) {
      return translateWriteError(error);
    }
  }

  /**
   * §4.7 steps 1, 4, 5, 6 and 7 — what a clone copies, and what it deliberately does not.
   *
   * COPIES: the ladder, with NEW ids and the same ordinal/code/title/codeLength, and every account,
   * with a NEW row id and `accountIdentityId` carried over VERBATIM. The new ids are minted HERE and
   * the parent links are resolved identity→new-id in memory, which is what makes §4.7's "no window
   * containing a half-linked tree" true: `createMany` writes the whole tree in ONE statement, and
   * PostgreSQL checks a self-referencing foreign key at the END of that statement.
   *
   * DOES NOT COPY: dimension VALUES (§4.7 step 7 — live operational data attached to level
   * identities; copying them would fork master data per version) and dimension RULES (§4.7 step 6).
   * The rule matrix EXISTS (FS-2B / T3) and is keyed to a version's OWN account rows, not to the
   * identities a clone carries verbatim — so a clone would inherit none. No route writes a rule yet
   * (D1), so this has no observable effect this phase; it is stated rather than left to be found.
   * Nothing is faked in their place: no rule row, no pin payload, no invented level. Step 2's pin
   * DECISION arrives in the payload `createDraft` already wrote, and step 8's audit event is written
   * by the service that called it.
   *
   * §4.3 row 12 IS RE-CHECKED AFTER THE WRITE, INSIDE THE TRANSACTION. `assertCloneIdentityMapping`
   * runs in the service BEFORE persistence, as the brief requires; this call is not a duplicate —
   * it is the only check that sees what the database actually holds, so a mapping that drifted
   * between the decision and the write aborts the transaction instead of committing a fork.
   */
  private async cloneInto(
    tx: Prisma.TransactionClient,
    tenantId: string,
    configurationId: string,
    plan: FinancialChartClonePlan
  ): Promise<void> {
    const source = await loadChartTx(tx, tenantId, plan.sourceVersionId);
    if (source === null) throw missingChart(plan.sourceVersionId);

    const ordinalByTierId = new Map(source.tiers.map((tier) => [tier.id, tier.ordinal]));
    const tierIdByOrdinal = new Map<number, string>();
    const tierRows = source.tiers.map((tier) => {
      const id = randomUUID();
      tierIdByOrdinal.set(tier.ordinal, id);
      return {
        id,
        tenantId,
        chartConfigurationId: configurationId,
        ordinal: tier.ordinal,
        code: tier.code,
        title: tier.title,
        codeLength: tier.codeLength,
        isPostingCapable: tier.isPostingCapable,
      };
    });
    if (tierRows.length > 0) await tx.financialAccountTier.createMany({ data: tierRows });

    const identityByAccountId = new Map(
      source.accounts.map((row) => [row.id, row.accountIdentityId])
    );
    const newIdByIdentity = new Map<string, string>();
    for (const account of source.accounts) {
      newIdByIdentity.set(account.accountIdentityId, randomUUID());
    }

    const accountRows = source.accounts.map((account) => {
      const ordinal = ordinalByTierId.get(account.tierId);
      const tierId = ordinal === undefined ? undefined : tierIdByOrdinal.get(ordinal);
      if (tierId === undefined) {
        refuseChartRule({
          code: FINANCIAL_CHART_ERROR.TIER_MISMATCH,
          message: `Account "${account.code}" names a rung this chart version's payload does not hold; the clone writes nothing.`,
          stableId: account.accountIdentityId,
        });
      }
      const id = newIdByIdentity.get(account.accountIdentityId);
      if (id === undefined) {
        refuseChartRule({
          code: FINANCIAL_CHART_ERROR.IDENTITY_REQUIRED,
          message: 'A cloned account has no new row id; the clone writes nothing.',
          stableId: account.accountIdentityId,
        });
      }
      const parentIdentity =
        account.parentAccountId === null
          ? null
          : (identityByAccountId.get(account.parentAccountId) ?? null);
      const parentAccountId =
        parentIdentity === null ? null : (newIdByIdentity.get(parentIdentity) ?? null);

      return {
        id,
        tenantId,
        chartConfigurationId: configurationId,
        tierId,
        accountIdentityId: account.accountIdentityId,
        code: account.code,
        title: account.title,
        parentAccountId,
        nature: account.nature,
        isPosting: account.isPosting,
        isControl: account.isControl,
        isAggregate: account.isAggregate,
        isActive: account.isActive,
        codePath: plan.codePathByStableId[account.accountIdentityId] ?? account.codePath,
        notes: account.notes,
      };
    });
    if (accountRows.length > 0) await tx.financialAccount.createMany({ data: accountRows });

    const written = await tx.financialAccount.findMany({
      where: { tenantId, chartConfigurationId: configurationId },
      select: { accountIdentityId: true },
    });
    assertCloneIdentityMapping({
      sourceStableIds: source.accounts.map((row) => row.accountIdentityId),
      clonedStableIds: written.map((row) => row.accountIdentityId),
      mintedIdentityCount: 0,
    });
  }

  /**
   * Replaces a DRAFT's payload — INCLUDING THE PIN — under an optimistic compare-and-set on
   * `updatedAt`.
   *
   * THE CAS IS THE CONCURRENCY DESIGN (§6.3, and §4.4.1's `expectedUpdatedAt`). Two operators editing
   * one draft must not silently overwrite each other: `updateMany` is used because it is the only
   * Prisma write that can say "…and `updated_at` is still the value I read", and a `count` of 0 is the
   * deterministic answer. The claim and the payload update share a transaction, so nothing can land
   * between the check and the write.
   *
   * `updated_at` IS WRITTEN EXPLICITLY rather than left to `@updatedAt`. The column IS the version of
   * the row as far as the CAS is concerned, so the write that changes the row must also be the write
   * that stamps it; a timestamp the client did not set is a change the next CAS cannot see. The C2 lab
   * proves the pair end to end: a fresh write advances the stamp, and a write carrying the previous
   * stamp is refused.
   *
   * `'missing'` AND `'conflict'` ARE DIFFERENT ANSWERS: a version that is not this tenant's, or that is
   * not a chart version, is MISSING (404 — it may not be "another tenant's", which would be an oracle);
   * a version that exists and is stale is a CONFLICT (409). The check is one extra read on the failure
   * path only.
   *
   * The PIN is written here and only here (§4.4.1), and only while `DRAFT` — which the service asserts
   * with C1's `assertPinWritable` and the state guard, not this file.
   */
  async replacePayload(
    tenantId: string,
    versionId: string,
    expectedUpdatedAt: Date | null,
    payload: FinancialChartPayloadWrite,
    outbox?: AuditOutboxPayload
  ): Promise<FinancialChartWrite<FinancialChartRecord>> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        await writeOutbox(tx, outbox);

        // F-002: the lock, THEN the DRAFT re-check. `assertDraft` in the service judged a version it read a
        // moment ago; this is the same judgement against the row the write is about to change.
        if (!(await holdDraftVersion(tx, tenantId, versionId))) return { status: 'missing' };

        const now = new Date();

        const claimed = await tx.financialConfigurationVersion.updateMany({
          where: {
            tenantId,
            id: versionId,
            scope: FINANCIAL_CHART_SCOPE,
            // THE STATE IS PART OF THE CLAIM, not only of the lock: the compare-and-set and the re-read above
            // must say the same thing, so a version that moved cannot be claimed by either. A zero count is
            // still read as the two facts it separates — «stale stamp» (the row is here) and «not yours or
            // not a chart» (it is not) — because that distinction is the caller's, and it is unchanged.
            status: 'DRAFT',
            ...(expectedUpdatedAt === null ? {} : { updatedAt: expectedUpdatedAt }),
          },
          // The note is written on BOTH the version and the payload, deliberately: FS-1's routes and
          // the audit snapshot read the version's, the chart screen loads the payload's, and one note
          // stored twice is cheaper than two notes that disagree.
          data: { notes: payload.notes, updatedAt: now },
        });

        if (claimed.count === 0) {
          const exists = await tx.financialConfigurationVersion.findFirst({
            where: { tenantId, id: versionId, scope: FINANCIAL_CHART_SCOPE },
            select: { id: true },
          });
          return exists === null ? { status: 'missing' } : { status: 'conflict' };
        }

        const written = await tx.financialChartOfAccountsConfiguration.updateMany({
          where: { tenantId, versionId, version: { is: { status: 'DRAFT' } } },
          data: {
            title: payload.title,
            description: payload.description,
            tierCount: payload.tierCount,
            separator: payload.separator,
            dimensionVersionId: payload.dimensionVersionId,
            notes: payload.notes,
            updatedAt: now,
          },
        });
        if (written.count === 0) return { status: 'missing' };

        const record = await loadChartTx(tx, tenantId, versionId);
        return record === null ? { status: 'missing' } : { status: 'written', value: record };
      });
    } catch (error) {
      return translateWriteError(error);
    }
  }

  /**
   * Writes a DRAFT's LADDER — §4.4.1's ladder route — as one transaction.
   *
   * THE LADDER IS RECONCILED, NOT REPLACED, because accounts POINT AT A RUNGS' ID: deleting the whole
   * ladder and re-inserting it would break every account's foreign key (or force a cascade that §4.5
   * forbids). Rungs are matched by ORDINAL — the identity a rung has inside its chart version — and
   * a rung's code, title and `codeLength` are updated in place, so an account stays where it is.
   *
   * THE DELETE COMES FIRST, AND THE DATABASE IS THE REASON IT CANNOT ORPHAN ANYTHING: `tier_id` is
   * `ON DELETE RESTRICT`, so a rung that still holds an account makes this statement fail (SQLSTATE
   * 23503) — and the service has already refused that case with `FINANCIAL_CHART_TIER_IN_USE` before
   * ever calling here. A service rule and a database fact, and both are true.
   *
   * `tierCount` FOLLOWS THE LADDER. §4.4.1 gives the ladder route an ARRAY (1..6 rungs), so the array's
   * length IS the count; the payload's `tierCount` is written from it in the same transaction instead of
   * being left to disagree with the rows it describes. A client that wants a different count is asking
   * for a different ladder.
   *
   * NO COMPARE-AND-SET HERE, and that is §4.4.1 rather than an omission: the ladder route's DTO carries
   * no `expectedUpdatedAt`, so two operators editing a ladder resolve last-writer-wins — while the
   * PAYLOAD route (the one that changes the version's metadata and its pin) is guarded. The asymmetry
   * is the plan's, is stated in this file rather than hidden, and is repeated in the C2 report.
   */
  async writeLadder(
    tenantId: string,
    versionId: string,
    ladder: readonly FinancialChartLadderWrite[],
    outbox?: AuditOutboxPayload
  ): Promise<FinancialChartWrite<FinancialChartRecord>> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        await writeOutbox(tx, outbox);

        // F-002: the lock, THEN the DRAFT re-check — and on THIS path the lock is the only guard that can
        // exist. A rung is addressed by `(tenant, chartConfigurationId, ordinal)`, carries no status, and the
        // ladder's rows are DELETED and UPSERTED rather than updated under a predicate; the accounts that
        // point at a rung are not touched here at all. So the ladder is reconciled only while the version row
        // is held, and a publication that commits in between is refused before the first delete.
        if (!(await holdDraftVersion(tx, tenantId, versionId))) return { status: 'missing' };

        const now = new Date();

        const configuration = await tx.financialChartOfAccountsConfiguration.findFirst({
          where: { tenantId, versionId },
          select: { id: true },
        });
        if (configuration === null) return { status: 'missing' };

        const existing = await tx.financialAccountTier.findMany({
          where: { tenantId, chartConfigurationId: configuration.id },
          select: { ordinal: true },
        });
        // SORTED HERE TOO, not only by the service: the repository is the boundary that has to be
        // deterministic on its own, and the statements it issues are what a log replays.
        const ordered = [...ladder].sort((left, right) => left.ordinal - right.ordinal);
        const kept = new Set(ordered.map((tier) => tier.ordinal));
        const removed = existing
          .filter((tier) => !kept.has(tier.ordinal))
          .map((tier) => tier.ordinal);
        if (removed.length > 0) {
          await tx.financialAccountTier.deleteMany({
            where: {
              tenantId,
              chartConfigurationId: configuration.id,
              ordinal: { in: removed },
            },
          });
        }

        // A ladder is at most SIX rungs (`FINANCIAL_MAX_ACCOUNT_TIERS`), so this loop is bounded by the
        // product's own ladder ceiling rather than by the data's size — not the N+1 a per-account loop
        // would be.
        for (const tier of ordered) {
          await tx.financialAccountTier.upsert({
            where: {
              tenantId_chartConfigurationId_ordinal: {
                tenantId,
                chartConfigurationId: configuration.id,
                ordinal: tier.ordinal,
              },
            },
            create: {
              tenantId,
              chartConfigurationId: configuration.id,
              ordinal: tier.ordinal,
              code: tier.code,
              title: tier.title,
              codeLength: tier.codeLength,
              isPostingCapable: tier.isPostingCapable,
              updatedAt: now,
            },
            update: {
              code: tier.code,
              title: tier.title,
              codeLength: tier.codeLength,
              isPostingCapable: tier.isPostingCapable,
              updatedAt: now,
            },
          });
        }

        const stamped = await tx.financialChartOfAccountsConfiguration.updateMany({
          where: { tenantId, versionId, version: { is: { status: 'DRAFT' } } },
          data: { tierCount: ladder.length, updatedAt: now },
        });
        // The count is read rather than ignored: `tierCount` is written FROM the ladder array, so a statement
        // that matched nothing would leave the payload describing a ladder nobody wrote. A zero count means
        // the payload row is gone (the lock above rules out a status change), which is this file's `missing`.
        if (stamped.count !== 1) return { status: 'missing' };

        const record = await loadChartTx(tx, tenantId, versionId);
        return record === null ? { status: 'missing' } : { status: 'written', value: record };
      });
    } catch (error) {
      return translateWriteError(error);
    }
  }

  /**
   * Creates ONE account — §4.1's "the account is a permanent IDENTITY, the row is a version" made
   * concrete: THE IDENTITY INSERT AND THE ACCOUNT ROW ARE ONE ACT.
   *
   * THIS IS THE ONLY `financialAccountIdentity.create` IN THIS FILE, and that is a load-bearing
   * property rather than a detail: §4.3 row 12 and §4.7 step 5 say a clone mints NOTHING, so the mint
   * exists in exactly one path — the one a human is present for. The repository spec asserts the
   * count of that call in this file, and the C2 lab asserts that a clone leaves
   * `count(*) FROM "FinancialAccountIdentity"` unchanged.
   *
   * THE TWO IN-TRANSACTION RE-CHECKS (rung and parent) ARE THE RACE THE SERVICE CANNOT SEE. The service
   * validates against the version it read; a concurrent draft edit — a ladder rung removed, a parent
   * deleted — lands between that read and this write. Both are refused with the code the DOMAIN uses
   * for the same fact (`..._TIER_MISMATCH`), because the fact is the same; only the moment differs.
   *
   * `codePath` ARRIVES COMPUTED. It is a materialised path built by `buildCodePath` over the resolved
   * chain (§4.2), and this file never re-derives it: a second implementation of "what is your path"
   * would be a second answer to the question the subtree index is queried with.
   */
  async createAccount(
    tenantId: string,
    versionId: string,
    createdByUserId: string | null,
    input: FinancialChartAccountWriteInput,
    outbox?: AuditOutboxPayload
  ): Promise<FinancialChartWrite<FinancialChartRecord>> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        await writeOutbox(tx, outbox);

        // F-002: the lock, THEN the DRAFT re-check — the statement-level guard this path cannot express.
        // `FinancialAccountIdentity` and `FinancialAccount` are INSERTED here rather than updated, and an
        // insert has no predicate; the composite foreign key to the payload carries no status either. So the
        // lock above is not one guard among several on this path — it is the guard, and it is taken before
        // the mint.
        if (!(await holdDraftVersion(tx, tenantId, versionId))) return { status: 'missing' };

        const configuration = await tx.financialChartOfAccountsConfiguration.findFirst({
          where: { tenantId, versionId },
          select: { id: true },
        });
        if (configuration === null) return { status: 'missing' };

        const tier = await tx.financialAccountTier.findFirst({
          where: {
            tenantId,
            chartConfigurationId: configuration.id,
            ordinal: input.tierOrdinal,
          },
          select: { id: true },
        });
        if (tier === null) {
          refuseChartRule({
            code: FINANCIAL_CHART_ERROR.TIER_MISMATCH,
            message: `Tier ${input.tierOrdinal} is not a rung of this chart version's ladder; no account was written.`,
          });
        }

        const parent =
          input.parentStableId === null
            ? null
            : await tx.financialAccount.findFirst({
                where: {
                  tenantId,
                  chartConfigurationId: configuration.id,
                  accountIdentityId: input.parentStableId,
                },
                select: { id: true },
              });
        if (input.parentStableId !== null && parent === null) {
          refuseChartRule({
            code: FINANCIAL_CHART_ERROR.TIER_MISMATCH,
            message: `Parent ${input.parentStableId} is not an account of this chart version; no account was written.`,
            stableId: input.parentStableId,
          });
        }

        const identity = await tx.financialAccountIdentity.create({
          data: { id: input.stableId, tenantId, createdByUserId },
          select: { id: true },
        });

        await tx.financialAccount.create({
          data: {
            id: input.accountId,
            tenantId,
            chartConfigurationId: configuration.id,
            tierId: tier.id,
            accountIdentityId: identity.id,
            code: input.code,
            title: input.title,
            parentAccountId: parent === null ? null : parent.id,
            nature: input.nature,
            isPosting: input.isPosting,
            isControl: input.isControl,
            isAggregate: input.isAggregate,
            codePath: input.codePath,
            notes: input.notes,
          },
        });

        const record = await loadChartTx(tx, tenantId, versionId);
        return record === null ? { status: 'missing' } : { status: 'written', value: record };
      });
    } catch (error) {
      return translateWriteError(error);
    }
  }

  /**
   * Edits ONE account of a version — §4.7's table of what may change inside a draft, as one act:
   * rename, re-code, re-parent, re-flag, plus the `codePath` of the account AND of its subtree.
   *
   * THE SUBTREE MOVES WITH ITS ANCESTOR, INSIDE THE SAME TRANSACTION. A code change that rewrote only
   * the account itself would leave descendants pointing at a path whose prefix no longer exists —
   * every subtree query (`WHERE code_path LIKE '1.11.%'`) would silently stop finding them. The paths
   * arrive COMPUTED (the service walks the prospective tree with `collectDescendants` and
   * `resolveAccountChain`), so this file writes values it did not decide, and the loop below is bounded
   * by the subtree's size.
   *
   * WHY ONE `updateMany` PER DESCENDANT RATHER THAN ONE RAW STATEMENT: a single
   * `UPDATE … SET code_path = replace(code_path, …)` would be one round trip and one silent hazard —
   * a textual replacement inside a materialised path that happens to match elsewhere corrupts rows the
   * edit never mentioned. This module owns no raw SQL, and the plan asks for the rewrite to be inside
   * the transaction, not for it to be fast.
   *
   * `'missing'` COVERS BOTH A FOREIGN TENANT AND A STABLE ID THIS VERSION DOES NOT HOLD: `:stableId` is
   * resolved THROUGH this version's account row (§4.4.1 — "foreign or absent is a 404, not a 403"), so
   * a probe learns nothing about other tenants' charts.
   */
  async updateAccount(
    tenantId: string,
    versionId: string,
    stableId: string,
    patch: FinancialChartAccountPatch,
    outbox?: AuditOutboxPayload
  ): Promise<FinancialChartWrite<FinancialChartRecord>> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        await writeOutbox(tx, outbox);

        // F-002: the lock, THEN the DRAFT re-check. The patch and the subtree rewrite below are two writes to
        // one child table under no version-status predicate of their own, so the lock is what keeps a
        // publication from landing between this transaction's first and last statement.
        if (!(await holdDraftVersion(tx, tenantId, versionId))) return { status: 'missing' };

        const now = new Date();

        const configuration = await tx.financialChartOfAccountsConfiguration.findFirst({
          where: { tenantId, versionId },
          select: { id: true },
        });
        if (configuration === null) return { status: 'missing' };

        const account = await tx.financialAccount.findFirst({
          where: {
            tenantId,
            chartConfigurationId: configuration.id,
            accountIdentityId: stableId,
          },
          select: { id: true },
        });
        if (account === null) return { status: 'missing' };

        let parentAccountId: string | null | undefined;
        if (patch.parentStableId !== undefined) {
          if (patch.parentStableId === null) {
            parentAccountId = null;
          } else {
            const parent = await tx.financialAccount.findFirst({
              where: {
                tenantId,
                chartConfigurationId: configuration.id,
                accountIdentityId: patch.parentStableId,
              },
              select: { id: true },
            });
            if (parent === null) {
              refuseChartRule({
                code: FINANCIAL_CHART_ERROR.TIER_MISMATCH,
                message: `Parent ${patch.parentStableId} is not an account of this chart version; nothing was written.`,
                stableId: patch.parentStableId,
              });
            }
            parentAccountId = parent.id;
          }
        }

        const patched = await tx.financialAccount.updateMany({
          where: {
            tenantId,
            chartConfigurationId: configuration.id,
            id: account.id,
            // The state travels into the statement that writes, through the account's own relation — the
            // shape the payload write uses above, and the one FS-2B's replace carries for the same reason.
            chartConfiguration: { version: { is: { status: 'DRAFT' } } },
          },
          data: {
            ...(patch.code === undefined ? {} : { code: patch.code }),
            ...(patch.title === undefined ? {} : { title: patch.title }),
            ...(parentAccountId === undefined ? {} : { parentAccountId }),
            ...(patch.nature === undefined ? {} : { nature: patch.nature }),
            ...(patch.isPosting === undefined ? {} : { isPosting: patch.isPosting }),
            ...(patch.isControl === undefined ? {} : { isControl: patch.isControl }),
            ...(patch.isAggregate === undefined ? {} : { isAggregate: patch.isAggregate }),
            ...(patch.notes === undefined ? {} : { notes: patch.notes }),
            ...(patch.codePath === undefined ? {} : { codePath: patch.codePath }),
            updatedAt: now,
          },
        });
        // §4.2 step 9: a zero-count conditional write becomes the typed answer rather than a silent success.
        // With the version row held above, the only cause left for a zero count is a missing account row —
        // the fact the read above already answers with `missing`.
        if (patched.count !== 1) return { status: 'missing' };

        for (const [descendantStableId, codePath] of Object.entries(
          patch.descendantCodePaths ?? {}
        )) {
          await tx.financialAccount.updateMany({
            where: {
              tenantId,
              chartConfigurationId: configuration.id,
              accountIdentityId: descendantStableId,
              chartConfiguration: { version: { is: { status: 'DRAFT' } } },
            },
            data: { codePath, updatedAt: now },
          });
        }

        const record = await loadChartTx(tx, tenantId, versionId);
        return record === null ? { status: 'missing' } : { status: 'written', value: record };
      });
    } catch (error) {
      return translateWriteError(error);
    }
  }

  /**
   * Deactivates or REACTIVATES one account — §4.3 row 10's «حذف هیچوقت پیشنهاد نمیشود», as one write.
   *
   * ONE COLUMN, TWO DIRECTIONS, and the repository does not care which: whether a deactivation is
   * allowed is §4.3 row 10's question (zero ACTIVE descendants), and whether a reactivation is allowed
   * is the service's state guard. Both are decided before this call. What this method guarantees is the
   * part the database must: the flip and its audit row commit together, and a stable id this version
   * does not hold flips NOTHING (`count === 0` → `'missing'`) instead of silently succeeding.
   */
  async setAccountActive(
    tenantId: string,
    versionId: string,
    stableId: string,
    isActive: boolean,
    outbox?: AuditOutboxPayload
  ): Promise<FinancialChartWrite<FinancialChartRecord>> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        await writeOutbox(tx, outbox);

        // F-002: the lock, THEN the DRAFT re-check. This path changes ONE column of ONE child row, which is
        // exactly the shape that cannot carry a version-status predicate — so the lock is taken before the
        // flip, and the flip's own predicate repeats the state through the account's `chartConfiguration`.
        if (!(await holdDraftVersion(tx, tenantId, versionId))) return { status: 'missing' };

        const now = new Date();

        const configuration = await tx.financialChartOfAccountsConfiguration.findFirst({
          where: { tenantId, versionId },
          select: { id: true },
        });
        if (configuration === null) return { status: 'missing' };

        const flipped = await tx.financialAccount.updateMany({
          where: {
            tenantId,
            chartConfigurationId: configuration.id,
            accountIdentityId: stableId,
            chartConfiguration: { version: { is: { status: 'DRAFT' } } },
          },
          data: { isActive, updatedAt: now },
        });
        if (flipped.count === 0) return { status: 'missing' };

        const record = await loadChartTx(tx, tenantId, versionId);
        return record === null ? { status: 'missing' } : { status: 'written', value: record };
      });
    } catch (error) {
      return translateWriteError(error);
    }
  }
}

/**
 * The 404 a foreign, an absent and a non-chart version SHARE.
 *
 * THE CODE IS FS-1'S, NOT A NEW ONE: `FINANCIAL_SETTINGS_VERSION_NOT_FOUND` is what
 * `settings.service.ts` answers when a version id resolves to nothing, and a chart version IS a
 * configuration version. A second code for the same fact would let a client tell "not yours" from
 * "does not exist" by comparing two error vocabularies — the cross-tenant oracle the isolation design
 * exists to deny.
 */
function missingChart(id: string): NotFoundException {
  return new NotFoundException({
    statusCode: 404,
    code: 'FINANCIAL_SETTINGS_VERSION_NOT_FOUND',
    id,
    message: 'That configuration version does not exist.',
  });
}
