import { ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { FinancialAuditGateway } from '../financial-audit.gateway';
import { FINANCIAL_AUDIT_RESOURCE } from '../financial.constants';
import type { FinancialActor } from '../financial-actor';
import { FINANCIAL_SETTINGS_ERROR, invalid } from '../settings/settings';
import type { FinancialConfigurationStatus } from '../settings/settings';
import {
  assertAccountOperationAllowed,
  assertChartLadder,
  assertChartStructure,
  assertCloneIdentityMapping,
  assertDeactivationAllowed,
  assertDimensionCompatible,
  assertPinWritable,
  assertReparentAllowed,
  assertTierRemovalAllowed,
  buildCodePath,
  checkDimensionPin,
  collectDescendants,
  countActiveDescendants,
  evaluateChartStructure,
  FINANCIAL_CHART_ERROR,
  FINANCIAL_CHART_SCOPE,
  FINANCIAL_CHART_SEPARATORS,
  FINANCIAL_MAX_ACCOUNT_TIERS,
  FINANCIAL_MIN_ACCOUNT_TIERS,
  normalizeAccountCode,
  orderAccounts,
  orderTiers,
  refuseChartRule,
  resolveAccountChain,
} from './chart';
import type {
  FinancialChartAccountInput,
  FinancialChartNature,
  FinancialChartPinInput,
  FinancialChartStructureInput,
  FinancialChartTierInput,
  FinancialChartValidationReport,
  FinancialChartViolation,
} from './chart';
import { FinancialChartRepository, notEditableVersion } from './chart.repository';
import { FinancialDimensionRepository } from '../dimension/dimension.repository';
import type {
  FinancialChartAccountWriteInput,
  FinancialChartClonePlan,
  FinancialChartLadderWrite,
  FinancialChartPayloadWrite,
  FinancialChartRecord,
  FinancialChartVersionSummary,
} from './chart.repository';
import type { FinancialConfigurationPublishGate } from '../settings/settings.repository';
import type { Prisma } from '../../../generated/financial-client';

/**
 * FS-2A / C2 — THE CHART OF ACCOUNTS: the application surface.
 *
 * WHAT THIS SERVICE OWNS, AND WHAT IT REFUSES TO OWN
 * --------------------------------------------------
 * It owns the ORDER of every chart act: resolve the version tenant-scoped (or 404), refuse an act the
 * version's state does not allow (409), DECIDE the accounting question with `chart.ts` — never with a
 * second implementation of a rule — ask the repository to write it, and name the audit event that
 * commits with the write. It builds no SQL (the repository does), validates no request SHAPE (C3's
 * DTOs do), and decides no permission (`@Roles` metadata the global `RolesGuard` enforces before this
 * code runs).
 *
 * THE C1 DISPATCH IS THE POINT OF THIS FILE. Every content write evaluates the WHOLE prospective chart
 * through `evaluateChartStructure` — the same function the structural report renders — with ONE
 * documented exemption: the two codes that describe CERTIFICATION rather than structure (see
 * `CERTIFICATION_ONLY_PIN_CODES`). That is why a rule can never be "half implemented" here: if a write
 * is accepted, the report a user reads for the same rows says the same thing.
 *
 * TENANT IDENTITY COMES FROM THE ACTOR, ALWAYS. `actor.tenantId` is read from `resolveFinancialActor`
 * (the request context's resolved tenant) and is the first argument of every repository call. No
 * payload field is ever consulted for it, and no method here takes a `tenantId` parameter.
 *
 * WHAT IS DELIBERATELY NOT HERE: the FS-1 lifecycle dispatch of §4.4.2. `validate` and `publish` are
 * FS-1's methods, they belong to the settings lifecycle, and the approved C2 scope excludes changing
 * them. This service therefore exposes the CONTENT of that decision — `validateStructure`, the
 * certification gate, which refuses exactly as §4.4.2 requires — and leaves the wiring of that gate
 * into `settings.service.ts` to the phase that owns the lifecycle (C3/C4, per the C2 brief).
 */

/** The audit `action` verbs of the chart surface — §4.4.1's `chart.*` vocabulary, one per mutation. */
export const FINANCIAL_CHART_AUDIT_ACTION = {
  CREATE: 'chart.create',
  CLONE: 'chart.clone',
  UPDATE_PAYLOAD: 'chart.update',
  UPDATE_LADDER: 'chart.tiers',
  ACCOUNT_CREATE: 'chart.account.create',
  ACCOUNT_UPDATE: 'chart.account.update',
  ACCOUNT_DEACTIVATE: 'chart.account.deactivate',
  ACCOUNT_REACTIVATE: 'chart.account.reactivate',
} as const;

/** The typed payload of a chart version, as the wire sees it. */
export interface FinancialChartPayloadView {
  title: string;
  description: string | null;
  tierCount: number;
  separator: string;
  /** The STORED pin (`null` while the draft is unpinned) — the resolved row travels as `pin`. */
  dimensionVersionId: string | null;
  notes: string | null;
}

/** One configuration version, as the wire sees it. */
export interface FinancialChartVersionView {
  id: string;
  scope: string;
  versionNumber: number;
  status: FinancialConfigurationStatus;
  effectiveFrom: string | null;
  effectiveTo: string | null;
  supersededById: string | null;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
  /** True while the version is a `DRAFT` — every content edit is refused after that (§4.4.1). */
  canEdit: boolean;
}

/** The resolved pin: the version the chart says it was validated against (§5.8). */
export interface FinancialChartPinView {
  versionId: string;
  status: FinancialConfigurationStatus;
  /**
   * FS-2A answered `false` with a constant. FS-2B MEASURES it: the pinned version's own payload row
   * decides (§6 points 1–3), so `false` is now a statement about THIS pin — that version carries no
   * ladder — and certification is refused for it.
   */
  hasDimensionPayload: boolean;
}

/** One rung, as the wire sees it. */
export interface FinancialChartTierView {
  id: string;
  ordinal: number;
  code: string;
  title: string;
  codeLength: number;
  isPostingCapable: boolean;
  /** How many accounts of THIS version sit on this rung — the UI's «خالی / در استفاده» fact. */
  accountCount: number;
}

/** One account of one version. `stableId` is the identity and never changes. */
export interface FinancialChartAccountView {
  stableId: string;
  accountId: string;
  code: string;
  title: string;
  tierOrdinal: number;
  tierCode: string | null;
  parentStableId: string | null;
  nature: FinancialChartNature;
  isPosting: boolean;
  isControl: boolean;
  isAggregate: boolean;
  isActive: boolean;
  codePath: string;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
}

/** The whole chart, server-sorted: rungs by ordinal, accounts by code — the order every report uses. */
export interface FinancialChartView {
  version: FinancialChartVersionView;
  payload: FinancialChartPayloadView;
  pin: FinancialChartPinView | null;
  tiers: FinancialChartTierView[];
  accounts: FinancialChartAccountView[];
}

/** One row of the version list. */
export interface FinancialChartVersionListView {
  version: FinancialChartVersionView;
  title: string | null;
  tierCount: number;
  accountCount: number;
}

/** §6.1's report, as the wire sees it — the C1 report plus the one derived fact a UI needs. */
export interface FinancialChartReportView extends FinancialChartValidationReport {
  blockingCount: number;
  /** True when nothing blocks CERTIFICATION. `false` is FS-2A's normal state (§5.8, §6.1). */
  canCertify: boolean;
}

/* ------------------------------------------------------------------------------------------------
 * What a caller may state — the shapes C3's DTOs will validate, in the service's own vocabulary
 * ---------------------------------------------------------------------------------------------- */

/** §4.4.1's `CreateFinancialChartVersionDto`, without `tenantId` and without any server-owned field. */
export interface FinancialChartDraftInput {
  title: string;
  description?: string | null;
  tierCount: number;
  separator?: string;
  dimensionVersionId?: string | null;
  /** §4.4.1's optional clone: the version to copy. Resolved tenant-scoped, 404 when foreign. */
  cloneFromVersionId?: string | null;
  notes?: string | null;
}

/** §4.4.1's `UpdateFinancialChartPayloadDto` — the same fields minus the clone, plus the CAS stamp. */
export interface FinancialChartPayloadInput {
  title: string;
  description?: string | null;
  tierCount: number;
  separator?: string;
  dimensionVersionId?: string | null;
  notes?: string | null;
  /** The `updatedAt` the caller READ, as an ISO instant — the compare-and-set (§6.3). */
  expectedUpdatedAt?: string | null;
}

/** §4.4.1's `UpsertChartTiersDto`: an array of 1..6 rungs, each identified by its ordinal. */
export interface FinancialChartLadderInput {
  ordinal: number;
  code: string;
  title: string;
  codeLength: number;
  isPostingCapable?: boolean;
}

/** §4.4.1's `CreateChartAccountDto`. `tierId` is NOT accepted — the tier is derived (§4.3 row 2). */
export interface FinancialChartAccountCreateInput {
  code: string;
  title: string;
  parentStableId?: string | null;
  /**
   * §4.4.1 lists `nature` as a field, and this interface makes it OPTIONAL for one accounting reason:
   * §4.3 row 7 says the nature is SET on the tier-1 ancestor and INHERITED below. A client that omits it
   * for a child therefore receives the ancestor's — the rule applied rather than restated — while a client
   * that STATES one still reaches C1, so a stated value that disagrees with the ancestor is refused with
   * `FINANCIAL_CHART_NATURE_CONFLICT` instead of being silently replaced. For a TIER-1 account, where
   * there is nothing to inherit, omitting it is a 400.
   */
  nature?: FinancialChartNature;
  isPosting?: boolean;
  isControl?: boolean;
  isAggregate?: boolean;
  notes?: string | null;
}

/** §4.4.1's `UpdateChartAccountDto`: the mutable fields, and nothing else. */
export interface FinancialChartAccountUpdateInput {
  code?: string;
  title?: string;
  parentStableId?: string | null;
  nature?: FinancialChartNature;
  isPosting?: boolean;
  isControl?: boolean;
  isAggregate?: boolean;
  notes?: string | null;
}

/**
 * The clone's own request shape: the new version's NAME, its note, and an optional RE-PIN.
 *
 * NO `tierCount` AND NO `separator`, deliberately: the ladder is copied wholesale from the source
 * (§4.7 step 4), so a request that stated a different size would contradict the rungs it is about to
 * receive. §4.4.1's create DTO carries them because creation may also be UNPINNED and UNCLONED; a clone
 * takes them from the thing it is cloning.
 */
export interface FinancialChartCloneInput {
  title: string;
  description?: string | null;
  /** The RE-PIN, when the operator selects a later `ANALYTICAL_DIMENSIONS` version (§4.7 step 2). */
  dimensionVersionId?: string | null;
  notes?: string | null;
}

/* ------------------------------------------------------------------------------------------------
 * Rows → the projection `chart.ts` reads — built ONCE per act, from the rows
 * ---------------------------------------------------------------------------------------------- */

/** The C1 projection of one version: the ladder by ordinal, the accounts by code, plus a lookup. */
interface FinancialChartProjection {
  tiers: FinancialChartTierInput[];
  accounts: FinancialChartAccountInput[];
  byStableId: Map<string, FinancialChartAccountInput>;
}

/**
 * Prisma rows → C1's input shapes, and NOTHING ELSE.
 *
 * THREE MAPPINGS ARE DECISIONS RATHER THAN MECHANICS, so each is stated:
 *
 *   * `stableId` IS `accountIdentityId` — the identity column is the id the API, the URLs and the
 *     future ledger use (the schema says why there is no second UUID), so nothing here invents one.
 *   * `parentStableId` is resolved through the parent's ROW id to its IDENTITY — the domain reasons in
 *     identities, while the self-FK stores a row id (a parent is a row of ONE version). When the parent
 *     row is absent — unrepresentable via the 3-column FK, and therefore a corruption if it happens —
 *     the ROW id is used as the stable id, which makes C1 report «Parent X is not an account of this
 *     chart version» instead of silently pretending the account is a root.
 *   * `requiredDimensionRules` is `0`, and that is a fact of this phase rather than a placeholder: the
 *     matrix EXISTS (FS-2B / T3), but revision 2.4 authorizes no route that writes a rule (D1) and
 *     decision D5 keeps this projection constant — so no account carries a REQUIRED dimension and
 *     every control account is flagged (§4.3 row 8). The domain already reads the count (§5.7); the
 *     day a write path exists, only this literal has to become the measurement.
 */
function toProjection(record: FinancialChartRecord): FinancialChartProjection {
  const tiers = orderTiers(
    record.tiers.map((tier) => ({
      id: tier.id,
      ordinal: tier.ordinal,
      code: tier.code,
      codeLength: tier.codeLength,
      isPostingCapable: tier.isPostingCapable,
    }))
  );
  const ordinalByTierId = new Map(record.tiers.map((tier) => [tier.id, tier.ordinal]));
  const identityByAccountId = new Map(
    record.accounts.map((row) => [row.id, row.accountIdentityId])
  );

  const accounts = orderAccounts(
    record.accounts.map((row) => ({
      stableId: row.accountIdentityId,
      accountId: row.id,
      code: row.code,
      // A rung the payload does not hold is a corruption; ordinal 0 makes C1 say so («Tier 0 is not a
      // rung of this ladder») rather than pretending the account sits at the first rung.
      tierOrdinal: ordinalByTierId.get(row.tierId) ?? 0,
      parentStableId:
        row.parentAccountId === null
          ? null
          : (identityByAccountId.get(row.parentAccountId) ?? row.parentAccountId),
      nature: row.nature,
      isPosting: row.isPosting,
      isControl: row.isControl,
      isAggregate: row.isAggregate,
      isActive: row.isActive,
      requiredDimensionRules: 0,
    }))
  );

  return { tiers, accounts, byStableId: new Map(accounts.map((row) => [row.stableId, row])) };
}

/**
 * THE TWO CODES A DRAFT WRITE EXEMPTS — and only these two, and only because §5.8 says so.
 *
 *   * `DIMENSION_PIN_REQUIRED` — the pin is "`NULL`-able in `DRAFT` and mandatory at
 *     `VALIDATED`/`PUBLISHED`" (§5.8). A draft that stated no pin is a legal draft; refusing it would
 *     make the first chart draft impossible to save, which is the deadlock §5.8 exists to avoid.
 *   * `DIMENSION_VERSION_NOT_PUBLISHED` — §5.8's table is explicit: "A `DRAFT`/`VALIDATED` pin — fine
 *     while both sides are drafts; the *chart* may not be certified against it". The refusal belongs to
 *     certification, and `validateStructure` is where it happens.
 *
 * NOT EXEMPT: `DIMENSION_VERSION_INVALID` (a dangling pointer, another tenant's version, another
 * scope's version, an id that resolves to nothing) and `DIMENSION_VERSION_ARCHIVED`. Those are defects
 * in a draft exactly as they are in a published version — the C2 brief's "do not create fake dimension
 * pins or bypass the dimension-version dependency" is enforced by keeping them.
 */
const CERTIFICATION_ONLY_PIN_CODES: readonly FinancialChartViolation['code'][] = [
  FINANCIAL_CHART_ERROR.DIMENSION_PIN_REQUIRED,
  FINANCIAL_CHART_ERROR.DIMENSION_VERSION_NOT_PUBLISHED,
];

/**
 * The C1 report, filtered to the rules a DRAFT WRITE must satisfy.
 *
 * ORDER IS PRESERVED, so the refusal a write produces is the FIRST violation of the same report the
 * report route returns — a client that branches on the code sees one answer, not two.
 */
function draftViolations(input: FinancialChartStructureInput): FinancialChartViolation[] {
  return evaluateChartStructure(input).blocking.filter(
    (violation) => !CERTIFICATION_ONLY_PIN_CODES.includes(violation.code)
  );
}

/** Refuses with C1's first violation and the COMPLETE blocking list, exactly as `assertChartStructure` does. */
function assertDraftClean(input: FinancialChartStructureInput): void {
  const blocking = draftViolations(input);
  if (blocking.length === 0) return;
  refuseChartRule(blocking[0], {
    scope: FINANCIAL_CHART_SCOPE,
    versionNumber: input.versionNumber,
    blocking,
  });
}

/* ------------------------------------------------------------------------------------------------
 * Rows → the wire: ONE projection per shape, shared by the responses AND the audit snapshots
 * ---------------------------------------------------------------------------------------------- */

/** A `DATE` column as the wire's ISO day, or `null`. */
function isoDay(value: Date | null): string | null {
  return value === null ? null : value.toISOString().slice(0, 10);
}

/** One version row, as the wire sees it. */
function toVersionView(version: FinancialChartRecord['version']): FinancialChartVersionView {
  return {
    id: version.id,
    scope: version.scope,
    versionNumber: version.versionNumber,
    status: version.status,
    effectiveFrom: isoDay(version.effectiveFrom),
    effectiveTo: isoDay(version.effectiveTo),
    supersededById: version.supersededById ?? null,
    notes: version.notes ?? null,
    createdAt: version.createdAt.toISOString(),
    updatedAt: version.updatedAt.toISOString(),
    // The affordance and the rule come from the same fact, so a disabled button in the UI and a 409
    // from this service cannot disagree.
    canEdit: version.status === 'DRAFT',
  };
}

/** The typed payload, as the wire sees it. */
function toPayloadView(record: FinancialChartRecord): FinancialChartPayloadView {
  return {
    title: record.payload.title,
    description: record.payload.description ?? null,
    tierCount: record.payload.tierCount,
    separator: record.payload.separator,
    dimensionVersionId: record.payload.dimensionVersionId ?? null,
    notes: record.payload.notes ?? null,
  };
}

/**
 * The RESOLVED pin, as the wire sees it — `null` when the draft states none.
 *
 * A stored id that resolves to NOTHING is reported as `payload.dimensionVersionId` present with
 * `pin: null`, which is exactly the distinction `checkDimensionPin` draws between "no pin" and "a
 * dangling pin". Hiding the dangling one would erase the defect from the screen that has to show it.
 */
function toPinView(record: FinancialChartRecord): FinancialChartPinView | null {
  if (record.pin === null) return null;
  return {
    versionId: record.pin.id,
    status: record.pin.status,
    hasDimensionPayload: record.pinHasDimensionPayload,
  };
}

/**
 * The whole chart, server-sorted: rungs by ordinal and accounts by CODE — the ordering `chart.ts`
 * defines (`orderTiers`, `orderAccounts`), reused rather than re-sorted here so two callers that load
 * the same rows in different orders still produce the same stream.
 */
function toChartView(record: FinancialChartRecord): FinancialChartView {
  const projection = toProjection(record);
  const tierRowById = new Map(record.tiers.map((row) => [row.id, row]));
  const accountRowById = new Map(record.accounts.map((row) => [row.id, row]));
  const accountsPerTier = new Map<string, number>();
  for (const row of record.accounts) {
    accountsPerTier.set(row.tierId, (accountsPerTier.get(row.tierId) ?? 0) + 1);
  }

  return {
    version: toVersionView(record.version),
    payload: toPayloadView(record),
    pin: toPinView(record),
    tiers: projection.tiers.map((tier) => {
      const row = tierRowById.get(tier.id);
      return {
        id: tier.id,
        ordinal: tier.ordinal,
        code: tier.code,
        title: row?.title ?? tier.code,
        codeLength: tier.codeLength,
        isPostingCapable: tier.isPostingCapable,
        accountCount: accountsPerTier.get(tier.id) ?? 0,
      };
    }),
    accounts: projection.accounts.map((account) => {
      const row = accountRowById.get(account.accountId);
      const tierRow = row === undefined ? undefined : tierRowById.get(row.tierId);
      return {
        stableId: account.stableId,
        accountId: account.accountId,
        code: account.code,
        title: row?.title ?? '',
        tierOrdinal: account.tierOrdinal,
        tierCode: tierRow?.code ?? null,
        parentStableId: account.parentStableId,
        nature: account.nature,
        isPosting: account.isPosting,
        isControl: account.isControl,
        isAggregate: account.isAggregate,
        isActive: account.isActive,
        codePath: row?.codePath ?? '',
        notes: row?.notes ?? null,
        createdAt: (row?.createdAt ?? record.version.createdAt).toISOString(),
        updatedAt: (row?.updatedAt ?? record.version.updatedAt).toISOString(),
      };
    }),
  };
}

/* ------------------------------------------------------------------------------------------------
 * The audit snapshots — what the trail records, and why it is not the whole chart
 * ---------------------------------------------------------------------------------------------- */

/**
 * The audit snapshot of a chart: the STRUCTURAL facts, not the tree.
 *
 * A clone of a two-thousand-account chart emits ONE event, and an event carrying every account would
 * make the trail the largest table in the database — the opposite of what a trail is for. What is
 * recorded is what a reader needs to answer «what was in force, and what changed»: the version, its
 * status, its title, the ladder's size, the pin, and how many accounts it held.
 */
function chartSnapshot(record: FinancialChartRecord) {
  return {
    scope: record.version.scope,
    versionNumber: record.version.versionNumber,
    status: record.version.status,
    title: record.payload.title,
    tierCount: record.payload.tierCount,
    separator: record.payload.separator,
    dimensionVersionId: record.payload.dimensionVersionId ?? null,
    ladderRungs: record.tiers.length,
    accounts: record.accounts.length,
  };
}

/** The audit snapshot of ONE account — the facts a reader of the trail needs to see the change. */
function accountSnapshot(row: FinancialChartRecord['accounts'][number]) {
  return {
    stableId: row.accountIdentityId,
    code: row.code,
    title: row.title,
    parentAccountId: row.parentAccountId ?? null,
    nature: row.nature,
    isPosting: row.isPosting,
    isControl: row.isControl,
    isAggregate: row.isAggregate,
    isActive: row.isActive,
    codePath: row.codePath,
  };
}

/**
 * The keys whose value actually changed between two snapshots — what the trail reports as touched.
 *
 * Copied in shape from `settings.service.ts`'s `changedFieldsBetween` rather than re-invented: two
 * answers to "what counts as changed" would make two events about the same kind of edit disagree, and a
 * reader comparing them would see a difference that is not there.
 */
function changedFields(before: Record<string, unknown>, after: Record<string, unknown>): string[] {
  return Object.keys(after).filter(
    (key) => JSON.stringify(before[key]) !== JSON.stringify(after[key])
  );
}

/**
 * §4.4.1 / §4.7 — only a PUBLISHED chart version is cloned.
 *
 * The refusal uses FS-1's transition code (409) rather than a new `FINANCIAL_CHART_*` member: the
 * vocabulary of chart refusals is C1's twenty codes and is closed, and this fact — "that version is in
 * the wrong state for this act" — is exactly what `FINANCIAL_SETTINGS_TRANSITION_REFUSED` names in
 * FS-1. A twenty-first chart code would also break C1's own completeness assertion, which is a fact the
 * C1 spec exercises and this phase must not silently undo.
 */
function assertCloneSource(record: FinancialChartRecord): void {
  if (record.version.status === 'PUBLISHED') return;
  throw new ConflictException({
    statusCode: 409,
    code: FINANCIAL_SETTINGS_ERROR.TRANSITION,
    status: record.version.status,
    message:
      'Only a published chart version can be cloned into a new draft; a draft is edited, and a correction after publication is a new version.',
  });
}

/* ------------------------------------------------------------------------------------------------
 * Guards and refusals — 404 before 409, always
 * ---------------------------------------------------------------------------------------------- */

/**
 * Editing is a DRAFT-only act — FS-1's publish-immutability rule, stated once for the chart.
 *
 * THE BODY IS NOT BUILT HERE ANY MORE (F-002). The repository refuses the same fact AT THE WRITE, under the
 * version row's lock, and both layers must answer with ONE body — so the refusal lives in
 * `chart.repository.ts` and this function delegates to it. The sentence the caller reads, the code and the
 * `status` detail are unchanged; what changed is that there is now one copy of them instead of two.
 */
function assertDraft(version: FinancialChartRecord['version']): void {
  if (version.status === 'DRAFT') return;
  throw notEditableVersion(version.status);
}

/**
 * The 404 a foreign, an absent and a non-chart version SHARE — the same code FS-1's own 404 uses, and
 * for the same reason: two vocabularies would let a client tell "not yours" from "does not exist".
 */
function missingChart(id: string): NotFoundException {
  return new NotFoundException({
    statusCode: 404,
    code: 'FINANCIAL_SETTINGS_VERSION_NOT_FOUND',
    id,
    message: 'That configuration version does not exist.',
  });
}

/**
 * The 404 codes of the chart CONTENT surface.
 *
 * `ACCOUNT` IS THE ONE CODE THIS PHASE ADDS TO THE WIRE VOCABULARY, and it is deliberately NOT a member
 * of `FINANCIAL_CHART_ERROR`. That record is the closure of §4.3's RULES — twenty codes, and C1's spec
 * asserts the set is EXACTLY those twenty — while a 404 is not a rule violation at all but an absence,
 * exactly as `FINANCIAL_SETTINGS_VERSION_NOT_FOUND` is an absence that FS-1 spells outside its own error
 * record too. Folding it into `FINANCIAL_CHART_ERROR` would silently invalidate C1's completeness
 * assertion and the 20/20 count C1's report proves; leaving it out keeps both true and keeps the two
 * vocabularies answering their own questions.
 */
export const FINANCIAL_CHART_NOT_FOUND = {
  VERSION: 'FINANCIAL_SETTINGS_VERSION_NOT_FOUND',
  ACCOUNT: 'FINANCIAL_CHART_ACCOUNT_NOT_FOUND',
} as const;

/** §4.4.1: «foreign or absent is a 404, not a 403» — and the two must be indistinguishable. */
function missingAccount(versionId: string, stableId: string): NotFoundException {
  return new NotFoundException({
    statusCode: 404,
    code: FINANCIAL_CHART_NOT_FOUND.ACCOUNT,
    versionId,
    stableId,
    message: 'That account is not an account of this chart version.',
  });
}

/**
 * A 400 for the one case §4.3 row 7 leaves to the caller: a nature that cannot be INHERITED.
 *
 * The nature is set on the tier-1 ancestor and inherited below, so a client may omit it for a child and
 * receive the ancestor's. A tier-1 account has no ancestor to inherit from, and a child whose chain does
 * not resolve has no ancestor the domain can name — in both cases the value is simply not derivable, and
 * asking for it is more honest than picking one. The second case is C1's own `resolved: false`: the
 * broken link is already reported by the placement rule, and this refusal only says WHO has to state the
 * nature while that is being fixed.
 */
function missingNatureFor(stableId: string, hasParent: boolean): never {
  if (!hasParent) {
    invalid(
      'nature',
      'A tier-1 account states its own nature: there is no ancestor to inherit it from.'
    );
  }
  invalid(
    'nature',
    `Account ${stableId}: the inherited nature cannot be resolved because its parent chain is broken; state the nature explicitly.`
  );
}

/**
 * §6.3's typed conflict: the draft moved under the caller's feet.
 *
 * BOTH STAMPS TRAVEL IN THE BODY — the one the caller presented and the one the row now carries — so
 * the client can say «نسخهٔ شما قدیمی است» with the actual values instead of a bare refusal, and a
 * support conversation needs no log access to reconstruct what happened.
 */
function staleDraft(versionId: string, expected: Date, current: Date): ConflictException {
  return new ConflictException({
    statusCode: 409,
    code: FINANCIAL_SETTINGS_ERROR.VERSION_CONFLICT,
    versionId,
    expectedUpdatedAt: expected.toISOString(),
    currentUpdatedAt: current.toISOString(),
    message:
      'This chart draft has changed since you read it. Reload it and apply your change again — nothing is silently overwritten.',
  });
}

/* ------------------------------------------------------------------------------------------------
 * Input normalisation — the SHAPE of a value, never its accounting meaning
 * ---------------------------------------------------------------------------------------------- */

/**
 * A required, trimmed text of at most `max` characters.
 *
 * SHAPE ONLY: whether a title is a good title is nobody's business here, and whether a CODE is legal is
 * `normalizeAccountCode`'s — which folds Persian digits and refuses a letter. This helper refuses an
 * empty string, a non-string and an over-long value, which is what §4.4.1's bounds are.
 */
function requiredText(value: unknown, field: string, max: number): string {
  if (typeof value !== 'string') invalid(field, 'This field is required and must be text.');
  const trimmed = value.trim();
  if (trimmed.length === 0) invalid(field, 'This field is required.');
  if (trimmed.length > max) {
    invalid(field, `At most ${max} characters; this one carries ${trimmed.length}.`);
  }
  return trimmed;
}

/** An optional text: absent and blank both mean "none", and an over-long value is a 400. */
function optionalText(value: unknown, field: string, max: number): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') invalid(field, 'This field must be text.');
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length > max) {
    invalid(field, `At most ${max} characters; this one carries ${trimmed.length}.`);
  }
  return trimmed;
}

/** §4.2's ladder size: 1..6, the ceiling `chart.ts` also enforces. */
function normalizeTierCount(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    invalid('tierCount', 'The ladder size is a whole number of tiers.');
  }
  if (value < FINANCIAL_MIN_ACCOUNT_TIERS || value > FINANCIAL_MAX_ACCOUNT_TIERS) {
    invalid(
      'tierCount',
      `A chart ladder has ${FINANCIAL_MIN_ACCOUNT_TIERS}..${FINANCIAL_MAX_ACCOUNT_TIERS} tiers; ${value} was stated.`
    );
  }
  return value;
}

/** The DISPLAY separator (`.` / `-` / none) — the stored `codePath` is dot-separated regardless (§4.2). */
function normalizeSeparator(value: unknown): string {
  if (value === undefined) return '.';
  const allowed = FINANCIAL_CHART_SEPARATORS as readonly string[];
  if (typeof value !== 'string' || !allowed.includes(value)) {
    invalid('separator', "The display separator is '.', '-' or '' (none).");
  }
  return value;
}

/** An account nature, when the caller states one. */
function normalizeNature(value: unknown): FinancialChartNature {
  if (value === 'DEBIT' || value === 'CREDIT') return value;
  invalid('nature', 'An account nature is DEBIT (بدهکار) or CREDIT (بستانکار).');
}

/** §4.4.1's `expectedUpdatedAt`: an ISO instant, or `null` for a caller that is not guarding. */
function parseInstant(value: unknown, field: string): Date | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') invalid(field, 'Expected an ISO instant.');
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    invalid(field, 'Expected an ISO instant, for example 2026-11-11T09:30:00.000Z.');
  }
  return parsed;
}

/**
 * A rung's CUMULATIVE code length: a positive whole number of digits.
 *
 * THE UPPER BOUND IS NOT CHECKED HERE, and that is deliberate: `checkChartLadder` refuses a rung whose
 * `codeLength` is outside 1..32 with `FINANCIAL_CHART_TIER_INVALID`, together with the strictly
 * increasing rule that makes a length identify a tier. Repeating the ceiling here would give the same
 * broken ladder two different refusal codes depending on which check ran first.
 */
function normalizeTierCodeLength(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    invalid('codeLength', 'A rung carries a whole number of digits, at least one.');
  }
  return value;
}

/** The ladder as the audit trail records it: ordinals and codes, never the row ids. */
function ladderShape(tiers: readonly FinancialChartTierInput[]) {
  return orderTiers(tiers).map((tier) => ({
    ordinal: tier.ordinal,
    code: tier.code,
    codeLength: tier.codeLength,
    isPostingCapable: tier.isPostingCapable,
  }));
}

/* ------------------------------------------------------------------------------------------------
 * The two C1 inputs a version produces
 * ---------------------------------------------------------------------------------------------- */

/** The C1 pin input for a stored id — `null` when it does not resolve, which C1 reports differently. */
function pinInputOf(
  record: FinancialChartRecord,
  storedDimensionVersionId: string
): FinancialChartPinInput | null {
  const pin = record.pin;
  if (pin === null || pin.id !== storedDimensionVersionId) return null;
  return {
    versionId: pin.id,
    tenantId: pin.tenantId,
    scope: pin.scope,
    status: pin.status,
    hasDimensionPayload: record.pinHasDimensionPayload,
  };
}

/**
 * The C1 structure input, built from the rows — the ONE place the two are joined.
 *
 * THE OVERRIDES ARE THE PROSPECTIVE STATE: a write reasons about the chart as it WILL be (a new
 * account in the set, a ladder with one rung fewer, a pin that is about to be written), so the caller
 * supplies what is changing and this function fills in the rest from the rows. A prospective PIN is
 * resolved by the caller — it cannot be read off a row that does not carry it yet — which is why
 * `dimensionPin` is an override distinct from `dimensionVersionId`.
 */
function structureInputOf(
  record: FinancialChartRecord,
  projection: FinancialChartProjection,
  overrides: {
    tiers?: readonly FinancialChartTierInput[];
    accounts?: readonly FinancialChartAccountInput[];
    tierCount?: number;
    dimensionVersionId?: string | null;
    dimensionPin?: FinancialChartPinInput | null;
  } = {}
): FinancialChartStructureInput {
  const dimensionVersionId =
    overrides.dimensionVersionId === undefined
      ? (record.payload.dimensionVersionId ?? null)
      : overrides.dimensionVersionId;
  const dimensionPin =
    overrides.dimensionPin === undefined
      ? dimensionVersionId === null
        ? null
        : pinInputOf(record, dimensionVersionId)
      : overrides.dimensionPin;

  return {
    versionNumber: record.version.versionNumber,
    // The actor's tenant — and the same value the rows were read under, so a pin that belongs to
    // another tenant fails `checkDimensionPin`'s tenant clause instead of passing unnoticed.
    tenantId: record.version.tenantId,
    tierCount: overrides.tierCount ?? record.payload.tierCount,
    tiers: overrides.tiers ?? projection.tiers,
    accounts: overrides.accounts ?? projection.accounts,
    dimensionVersionId,
    dimensionPin,
  };
}

/**
 * The `codePath` of every account asked for, computed with `chart.ts` from the tree in hand.
 *
 * AN UNRESOLVABLE CHAIN PRODUCES NO ENTRY, deliberately: the caller falls back to the STORED path (the
 * clone) or leaves the row alone (an edit), because inventing a path for a broken chain would write a
 * plausible-looking address for a tree that does not hold together. `resolveAccountChain` sets
 * `resolved: false` for exactly the cases C1 reports once and never guesses at — its own doc says so.
 */
function computedCodePaths(
  projection: FinancialChartProjection,
  stableIds: readonly string[]
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const stableId of stableIds) {
    const account = projection.byStableId.get(stableId);
    if (account === undefined) continue;
    const chain = resolveAccountChain(projection.byStableId, account);
    if (!chain.resolved) continue;
    out[stableId] = buildCodePath(chain.codes);
  }
  return out;
}

/** §6.1's report plus the one derived fact a UI needs. */
function toReportView(report: FinancialChartValidationReport): FinancialChartReportView {
  return {
    ...report,
    blockingCount: report.blocking.length,
    canCertify: report.blocking.length === 0,
  };
}

/* ------------------------------------------------------------------------------------------------
 * The service
 * ---------------------------------------------------------------------------------------------- */

@Injectable()
export class FinancialChartService {
  private readonly logger = new Logger(FinancialChartService.name);

  constructor(
    private readonly repository: FinancialChartRepository,
    private readonly audit: FinancialAuditGateway,
    /**
     * FS-2B — THE DIMENSION SIDE OF §4.7 STEP 2'S COMPATIBILITY CHECK, and the only reason a chart service holds a
     * second repository.
     *
     * A clone may re-pin to a LATER dimension version, and the rule that decides it compares what THIS chart's
     * rules reference with what THAT version defines. The first list is the chart repository's own table; the
     * second lives on the dimension side, and decision D4's condition forbids standing in for it with a literal
     * `[]`. Both are read-only queries, both are tenant-scoped, and neither can write anything.
     *
     * THE DIRECTION IS ONE WAY AND DELIBERATE: the dimension service never imports the chart, so there is no cycle
     * — and `FinancialModule` provides both, so Nest resolves it without a forward reference.
     */
    private readonly dimensions: FinancialDimensionRepository
  ) {}

  /** Every chart version of the tenant, newest first — a list route's projection, counts included. */
  async listVersions(
    actor: FinancialActor,
    filter: { status?: FinancialConfigurationStatus } = {}
  ): Promise<FinancialChartVersionListView[]> {
    const summaries: FinancialChartVersionSummary[] = await this.repository.listChartVersions(
      actor.tenantId,
      filter
    );
    return summaries.map((summary) => ({
      version: toVersionView(summary.version),
      title: summary.payload?.title ?? null,
      tierCount: summary.tierCount,
      accountCount: summary.accountCount,
    }));
  }

  /** One chart version, loaded WHOLE: version, payload, pin, ladder and accounts (server-sorted). */
  async get(actor: FinancialActor, versionId: string): Promise<FinancialChartView> {
    return toChartView(await this.requireChart(actor, versionId));
  }

  /**
   * §6.1's structural report, READ-ONLY. It never throws because of a violation: a report that refuses
   * is not a report, and the screen that shows «خطاهای ساختاری» must be able to render a chart that is
   * full of them. A chart that does not resolve at all is still a 404 — that is a different fact.
   */
  async structuralReport(
    actor: FinancialActor,
    versionId: string
  ): Promise<FinancialChartReportView> {
    const record = await this.requireChart(actor, versionId);
    const projection = toProjection(record);
    return toReportView(evaluateChartStructure(structureInputOf(record, projection)));
  }

  /**
   * THE CERTIFICATION GATE — the CONTENT of §4.4.2's `validate` branch, and the operation the FS-1
   * lifecycle calls (FS-2A / C4).
   *
   * It refuses with C1's first blocking violation and the COMPLETE report attached, exactly as
   * `assertChartStructure` does and exactly as §4.4.2 requires of `validate`. In FS-2A it refuses for
   * EVERY draft, because no legal pin can exist before FS-2B (the pin has no payload to point at), and
   * that is the phase's honest capability: a draft is complete and uncertifiable.
   *
   * `client` IS THE PUBLISH TRANSACTION'S CLIENT WHEN THE LIFECYCLE CALLS IT, and that is the whole
   * reason the parameter exists (§4.4.2's publish branch, §5.8's "runs before the incumbent is
   * closed"). The facts this gate decides are facts about OTHER ROWS — the pinned dimension version's
   * scope and status, its payload's existence — and those rows can change between an earlier `validate`
   * and the publish. Reading them through the caller's transaction is what makes the decision and the
   * commit one act instead of two moments; reading them through this repository's own client would be
   * the time-of-check/time-of-use gap the plan names. `undefined` means "this repository's own client",
   * which is what the read-only route and `validate` pass.
   */
  async assertCertifiable(
    actor: FinancialActor,
    versionId: string,
    client?: Prisma.TransactionClient
  ): Promise<FinancialChartReportView> {
    const record = await this.requireChart(actor, versionId, client);
    const projection = toProjection(record);
    const input = structureInputOf(record, projection);
    assertChartStructure(input);

    // FS-2A CANNOT REACH THIS LINE, AND THAT IS THE PHASE'S HONEST STATE: a legal pin needs an
    // `ANALYTICAL_DIMENSIONS` version that CARRIES a payload (§4.6 rule 4), and FS-2B's payload table does
    // not exist — so `checkDimensionPin` refuses every chart, with a pin (`..._DIMENSION_VERSION_INVALID`)
    // or without one (`..._DIMENSION_PIN_REQUIRED`). The object below is exactly what
    // `evaluateChartStructure` returns when nothing blocks, and the spec proves that by comparing the
    // REFUSAL path against C1's own report for the same fixture — the reachable path — rather than
    // pretending to exercise a success this phase cannot build.
    return toReportView({
      scope: FINANCIAL_CHART_SCOPE,
      versionNumber: input.versionNumber,
      blocking: [],
      warnings: [],
    });
  }

  /**
   * §6.1's report AS A REFUSAL, under the name the read route's sibling uses: the same decision
   * `assertCertifiable` makes, kept as its own method because the C2 brief named this operation and
   * C3's spec pins it. It is a delegation and deliberately nothing else — a second implementation here
   * would be a second answer to "may this chart be certified", which is the defect class this whole
   * plan exists to remove.
   */
  async validateStructure(
    actor: FinancialActor,
    versionId: string
  ): Promise<FinancialChartReportView> {
    return this.assertCertifiable(actor, versionId);
  }

  /**
   * §4.4.2's PUBLISH GATE, as the closure the settings repository runs INSIDE its publish transaction.
   *
   * WHAT IT IS: `assertCertifiable` — the structural rules AND the §5.8 pin rules, which is a SUPERSET
   * of the two refusals §4.4.2 names for publish (`..._DIMENSION_PIN_REQUIRED`,
   * `..._DIMENSION_VERSION_NOT_PUBLISHED`). The plan's table asks publish to re-assert the PIN; this gate
   * re-asserts the pin and the structure both, which can never admit a chart `validate` would refuse and
   * can refuse one whose content was reached by a path that bypassed the lifecycle. §5.8's rule is
   * "nothing at read time re-resolves the pin" — and this is not a read, it is the moment of commitment.
   *
   * WHY A CLOSURE AND NOT A CALL: the gate must run inside the transaction the PUBLISH owns, and only
   * `FinancialSettingsRepository.publish` can open that transaction. Returning a function keeps the
   * transaction in one owner's hands and gives the scope exactly one thing to contribute — a callable
   * that either returns or throws. `settings.service.ts` passes it; the repository runs it first.
   */
  publishGate(actor: FinancialActor, versionId: string): FinancialConfigurationPublishGate {
    return async (tx: Prisma.TransactionClient): Promise<void> => {
      await this.assertCertifiable(actor, versionId, tx);
    };
  }

  /** Loads one version tenant-scoped, or refuses with the shared 404 (foreign and absent alike). */
  private async requireChart(
    actor: FinancialActor,
    versionId: string,
    client?: Prisma.TransactionClient
  ): Promise<FinancialChartRecord> {
    const record = await this.repository.loadChart(actor.tenantId, versionId, client);
    if (record === null) throw missingChart(versionId);
    return record;
  }

  /**
   * Creates a chart DRAFT — §4.4.1's version route, and §4.7's clone when a source is named.
   *
   * A BRAND-NEW CHART IS EMPTY, AND THAT IS NOT A VIOLATION: the ladder arrives through its own route
   * (§4.4.1's array of rungs), so creation checks the PAYLOAD's shape and THE PIN's conditions and
   * nothing of the ladder's or the tree's — there are no rungs and no accounts to judge yet. The first
   * act that judges structure is the ladder write, and it judges it through the same C1 function the
   * report renders. Refusing creation for having no rungs would make an empty chart impossible to
   * create, which is the deadlock §5.8 already taught this plan to avoid.
   */
  async createDraft(
    actor: FinancialActor,
    input: FinancialChartDraftInput
  ): Promise<FinancialChartView> {
    const source =
      input.cloneFromVersionId === undefined || input.cloneFromVersionId === null
        ? null
        : await this.requireChart(actor, input.cloneFromVersionId);
    return this.createFrom(actor, this.normalizeDraftPayload(input, source), source);
  }

  /**
   * §4.4.1's clone: «clone PUBLISHED chart into a new draft», with the payload's metadata chosen by the
   * operator and the pin either copied unchanged or re-pointed (§4.7 step 2).
   *
   * A SEPARATE DOOR, ONE ALGORITHM: this method differs from `createDraft` in exactly one way — the
   * source is required and its status is checked — and it hands the same normalised payload to the same
   * private `createFrom`. Two doors and one clone is what keeps the identity rules from having two
   * implementations.
   */
  async clone(
    actor: FinancialActor,
    sourceVersionId: string,
    input: FinancialChartCloneInput
  ): Promise<FinancialChartView> {
    const source = await this.requireChart(actor, sourceVersionId);
    return this.createFrom(actor, this.normalizeDraftPayload(input, source), source);
  }

  /**
   * The ONE creation path: plan the clone → resolve the pin → write in one transaction → project.
   *
   * THE VERSION ID IS MINTED HERE, and that is a deliberate exception to "the database mints ids": the
   * audit row is written INSIDE the same transaction as the version (the C2 brief's transactional-audit
   * requirement), and an audit event that cannot name the thing it is about is not an audit event. The
   * identity ids follow the same rule for the same reason — C1 reasons about a `stableId`, so the id the
   * domain judged is the id stored.
   */
  private async createFrom(
    actor: FinancialActor,
    payload: FinancialChartPayloadWrite,
    source: FinancialChartRecord | null
  ): Promise<FinancialChartView> {
    if (source !== null) assertCloneSource(source);

    const versionId = randomUUID();
    const pin = await this.resolveDraftPin(actor, payload.dimensionVersionId);
    const clone = source === null ? null : await this.clonePlan(source, payload.dimensionVersionId);

    const outbox = this.audit.buildOutboxPayload(actor, {
      action:
        source === null ? FINANCIAL_CHART_AUDIT_ACTION.CREATE : FINANCIAL_CHART_AUDIT_ACTION.CLONE,
      resource: FINANCIAL_AUDIT_RESOURCE.SETTINGS,
      resourceId: versionId,
      newValue: {
        versionId,
        sourceVersionId: source === null ? null : source.version.id,
        title: payload.title,
        tierCount: payload.tierCount,
        separator: payload.separator,
        dimensionVersionId: payload.dimensionVersionId,
        // §4.7 step 8: the event names the source, the new version and the PIN DECISION.
        pinResolved: pin === null ? null : { versionId: pin.versionId, status: pin.status },
        clonedTiers: source === null ? 0 : source.tiers.length,
        clonedAccounts: source === null ? 0 : source.accounts.length,
        identitiesMinted: 0,
      },
    });

    const result = await this.repository.createDraft(
      actor.tenantId,
      actor.userId,
      versionId,
      payload,
      clone,
      outbox
    );
    if (result.status !== 'written') throw missingChart(versionId);
    return toChartView(result.value);
  }

  /**
   * Resolves a STATED pin and refuses one a DRAFT may not hold.
   *
   * THE SUBSET IS §5.8's, NOT A CONVENIENCE. `checkDimensionPin` decides five facts; a draft write exempts
   * exactly the two that describe CERTIFICATION (no pin at all, and a pin that is not `PUBLISHED` yet),
   * leaving the other three refused at draft time as at certification time: a dangling pointer, another
   * tenant's version, another scope's version, and an `ARCHIVED` one. A chart therefore cannot be made to
   * point at something that is not an `ANALYTICAL_DIMENSIONS` structure of this tenant — which is the
   * dependency the C2 brief forbids bypassing.
   *
   * THE RESOLVED PIN IS RETURNED so the caller can put the SAME resolution into C1's structure input: a
   * second lookup would be a second answer, and the rule would be judging a different row than the one
   * about to be written.
   */
  private async resolveDraftPin(
    actor: FinancialActor,
    dimensionVersionId: string | null
  ): Promise<FinancialChartPinInput | null> {
    if (dimensionVersionId === null) return null;

    const resolved = await this.repository.resolveDimensionVersion(
      actor.tenantId,
      dimensionVersionId
    );
    const pin: FinancialChartPinInput | null =
      resolved === null
        ? null
        : {
            versionId: resolved.versionId,
            tenantId: resolved.tenantId,
            scope: resolved.scope,
            status: resolved.status,
            hasDimensionPayload: resolved.hasDimensionPayload,
          };

    const blocking = checkDimensionPin({
      tenantId: actor.tenantId,
      dimensionVersionId,
      dimensionPin: pin,
    }).filter((violation) => !CERTIFICATION_ONLY_PIN_CODES.includes(violation.code));

    if (blocking.length > 0) {
      refuseChartRule(blocking[0], { scope: FINANCIAL_CHART_SCOPE, blocking });
    }
    return pin;
  }

  /**
   * The payload a NEW version is born with — §4.7 steps 2-4 for the clone's half, the request's own
   * fields for the rest.
   *
   * ON A CLONE THE LADDER'S SIZE AND THE SEPARATOR COME FROM THE SOURCE, not from the request: the
   * ladder is copied wholesale (§4.7 step 4), so a request that stated a different `tierCount` would be
   * asking for a payload that contradicts the rungs it is about to receive. `title`, `description` and
   * `notes` are the operator's — the new version needs its own name — and the PIN is the request's when
   * it states one, the source's otherwise (§4.7 step 2's "copy `dimensionVersionId` unchanged").
   */
  private normalizeDraftPayload(
    input: {
      title: string;
      description?: string | null;
      tierCount?: unknown;
      separator?: unknown;
      dimensionVersionId?: string | null;
      notes?: string | null;
    },
    source: FinancialChartRecord | null
  ): FinancialChartPayloadWrite {
    const statedPin = input.dimensionVersionId;
    return {
      title: requiredText(input.title, 'title', 200),
      description: optionalText(input.description, 'description', 500),
      tierCount: source === null ? normalizeTierCount(input.tierCount) : source.payload.tierCount,
      separator: source === null ? normalizeSeparator(input.separator) : source.payload.separator,
      dimensionVersionId:
        statedPin === undefined || statedPin === null
          ? (source?.payload.dimensionVersionId ?? null)
          : statedPin,
      notes: optionalText(input.notes, 'notes', 500),
    };
  }

  /**
   * §4.7 steps 1-5, as the DECISIONS the repository will carry out: which version is the source, and the
   * `codePath` each copied account keeps.
   *
   * THE PRE-PERSISTENCE `assertCloneIdentityMapping` CALL IS DEFINITIONAL, AND SAYS SO. The plan here is
   * "every source account maps onto ITS OWN identity, and nothing is minted" — so the two sets are equal
   * by construction, and the call cannot fail today. It is still made, because it is the line a future
   * change has to cross: the day somebody decides a re-cut code deserves a new identity, this call
   * starts failing and the reviewer sees the decision instead of discovering it in a version whose
   * accounts silently stopped being the same accounts. The EMPIRICAL check — against what the database
   * actually holds — runs inside the transaction, in the repository.
   *
   * A RE-PIN IS CHECKED WITH §4.7's OWN RULE: `assertDimensionCompatible` decides whether a later
   * dimension version still holds every level identity a non-`FORBIDDEN` rule references. FS-2A passed
   * two literal empty arrays here (no matrix existed then), so the call could not fail; this delegates
   * to `clonePlanAsync`, which passes the REAL lists instead — see below.
   */
  private clonePlan(
    source: FinancialChartRecord,
    nextDimensionVersionId: string | null
  ): Promise<FinancialChartClonePlan> {
    return this.clonePlanAsync(source, nextDimensionVersionId);
  }

  /**
   * The clone plan, with §4.7 step 2's COMPATIBILITY CHECK reading REAL LISTS.
   *
   * FS-2A made the call with two literal empty arrays and said why: "In FS-2A the referenced set is EMPTY (FS-2B's
   * matrix does not exist), so the call cannot fail — and it is made anyway, because a rule whose checking site
   * does not exist yet is a rule nobody remembers to add." FS-2B keeps the call and replaces the literals with the
   * two queries that answer it — the chart version's own rule rows, and the level identities the TARGET dimension
   * version defines — because decision D4's condition forbids a hardcoded empty list standing in for real data.
   */
  private async clonePlanAsync(
    source: FinancialChartRecord,
    nextDimensionVersionId: string | null
  ): Promise<FinancialChartClonePlan> {
    const projection = toProjection(source);
    const stableIds = projection.accounts.map((account) => account.stableId);

    assertCloneIdentityMapping({
      sourceStableIds: stableIds,
      clonedStableIds: stableIds,
      mintedIdentityCount: 0,
    });

    const currentDimensionVersionId = source.payload.dimensionVersionId ?? null;
    if (nextDimensionVersionId !== currentDimensionVersionId && nextDimensionVersionId !== null) {
      const [referencedLevelIdentityIds, availableLevelIdentityIds] = await Promise.all([
        this.repository.loadRuleLevelIdentityIds(source.version.tenantId, source.payload.id),
        this.dimensions.loadLevelIdentityIds(source.version.tenantId, nextDimensionVersionId),
      ]);
      assertDimensionCompatible({
        dimensionVersionId: nextDimensionVersionId,
        referencedLevelIdentityIds,
        availableLevelIdentityIds,
      });
    }

    const computed = computedCodePaths(projection, stableIds);
    for (const row of source.accounts) {
      const computedPath = computed[row.accountIdentityId];
      if (computedPath === undefined || computedPath === row.codePath) continue;
      // A source whose stored path disagrees with the tree it holds is a defect this clone CORRECTS —
      // the plan says the path is computed (§4.7 step 5). Correcting it silently would hide the defect,
      // so it is written to the log with both values, and the copy carries the computed one.
      this.logger.warn(
        `Chart clone recomputes a stored codePath: version ${source.version.id} account ${row.accountIdentityId} stored "${row.codePath}", computed "${computedPath}"`
      );
    }

    return { sourceVersionId: source.version.id, codePathByStableId: computed };
  }

  /**
   * Replaces a DRAFT's payload — metadata and the PIN — under the compare-and-set of §6.3.
   *
   * THREE THINGS HAPPEN BEFORE THE WRITE, IN THIS ORDER, and each is C1's decision rather than a rule
   * restated here:
   *
   *   1. the version must be a `DRAFT` (409 `..._NOT_EDITABLE` otherwise) — publish immutability;
   *   2. the pin must be WRITABLE (`assertPinWritable`): a re-point after the draft is gone is refused
   *      with `FINANCIAL_CHART_DIMENSION_PIN_IMMUTABLE`, while writing the same value again is not a
   *      re-point at all — which is what makes an idempotent save legal;
   *   3. the PROSPECTIVE chart must satisfy every draft-level rule (`assertDraftClean`), with the new
   *      `tierCount` and the new pin in place: a payload that says "four tiers" over a three-rung ladder
   *      is refused with `FINANCIAL_CHART_TIER_INVALID` before anything is written.
   *
   * THE CAS IS STILL OPTIONAL, AND THAT IS §4.4.1: `expectedUpdatedAt` is "optional, always sent by the
   * UI". A caller that omits it accepts last-writer-wins knowingly; a caller that sends it can never
   * overwrite a change it did not see. The refusal is a 409 whose body carries BOTH stamps.
   */
  async updatePayload(
    actor: FinancialActor,
    versionId: string,
    input: FinancialChartPayloadInput
  ): Promise<FinancialChartView> {
    const record = await this.requireChart(actor, versionId);
    assertDraft(record.version);

    const expected = parseInstant(input.expectedUpdatedAt, 'expectedUpdatedAt');
    const projection = toProjection(record);
    const dimensionVersionId =
      input.dimensionVersionId === undefined
        ? (record.payload.dimensionVersionId ?? null)
        : (input.dimensionVersionId ?? null);

    assertPinWritable({
      versionId,
      versionStatus: record.version.status,
      currentDimensionVersionId: record.payload.dimensionVersionId ?? null,
      nextDimensionVersionId: dimensionVersionId,
    });

    const pin = await this.resolveDraftPin(actor, dimensionVersionId);
    const payload: FinancialChartPayloadWrite = {
      title: requiredText(input.title, 'title', 200),
      description: optionalText(input.description, 'description', 500),
      tierCount: normalizeTierCount(input.tierCount),
      separator: normalizeSeparator(input.separator),
      dimensionVersionId,
      notes: optionalText(input.notes, 'notes', 500),
    };

    assertDraftClean(
      structureInputOf(record, projection, {
        tierCount: payload.tierCount,
        dimensionVersionId,
        dimensionPin: pin,
      })
    );

    const outbox = this.audit.buildOutboxPayload(actor, {
      action: FINANCIAL_CHART_AUDIT_ACTION.UPDATE_PAYLOAD,
      resource: FINANCIAL_AUDIT_RESOURCE.SETTINGS,
      resourceId: versionId,
      oldValue: chartSnapshot(record),
      newValue: {
        ...chartSnapshot(record),
        title: payload.title,
        description: payload.description,
        tierCount: payload.tierCount,
        separator: payload.separator,
        dimensionVersionId: payload.dimensionVersionId,
      },
      changedFields: changedFields(chartSnapshot(record), {
        title: payload.title,
        tierCount: payload.tierCount,
        separator: payload.separator,
        dimensionVersionId: payload.dimensionVersionId,
      }),
    });

    const result = await this.repository.replacePayload(
      actor.tenantId,
      versionId,
      expected,
      payload,
      outbox
    );
    if (result.status === 'missing') throw missingChart(versionId);
    if (result.status === 'conflict') {
      // The row's CURRENT stamp is read from the reload the repository already performed: the conflict
      // is reported with both values, and no second write is attempted.
      const current = await this.repository.findVersion(actor.tenantId, versionId);
      throw staleDraft(
        versionId,
        expected ?? record.version.updatedAt,
        current?.updatedAt ?? record.version.updatedAt
      );
    }
    return toChartView(result.value);
  }

  /**
   * Writes a DRAFT's LADDER — §4.4.1's rung route, and the FIRST act that judges structure.
   *
   * TWO C1 CALLS, AND NO FULL REPORT, and the difference is the plan's: `assertChartLadder` decides the
   * ladder's own shape (1..6 rungs, ordinals contiguous from 1, `codeLength` strictly increasing) and
   * `assertTierRemovalAllowed` decides whether a rung being dropped still holds accounts
   * (`FINANCIAL_CHART_TIER_IN_USE`). What is deliberately NOT run is the full draft report — because
   * §4.4.1's own note on `assertTierRemovalAllowed` says a `codeLength` change that strands existing
   * accounts is ALLOWED and REPORTED per account with `..._CODE_FORMAT`, not refused. A ladder edit is
   * therefore accepted, and the structural report is where the owner sees what it did to the codes.
   *
   * A RUNG'S `title` IS REQUIRED AND A RUNG'S `id` IS NOT A REQUEST FIELD: rungs are matched by ORDINAL,
   * which is what lets the repository update a rung in place and keep every account's `tier_id` valid
   * (§4.4.1). The id this method puts in the C1 projection is the EXISTING row's when the ordinal is
   * already there — the domain is shown the ladder as it will be, not a set of new rows.
   */
  async writeLadder(
    actor: FinancialActor,
    versionId: string,
    tiers: readonly FinancialChartLadderInput[]
  ): Promise<FinancialChartView> {
    const record = await this.requireChart(actor, versionId);
    assertDraft(record.version);

    const projection = toProjection(record);
    const writes: FinancialChartLadderWrite[] = tiers
      .map((tier) => ({
        ordinal: tier.ordinal,
        code: requiredText(tier.code, 'code', 32),
        title: requiredText(tier.title, 'title', 100),
        codeLength: normalizeTierCodeLength(tier.codeLength),
        isPostingCapable: tier.isPostingCapable ?? true,
      }))
      // SORTED BY ORDINAL, not by the order the request happened to send: the repository upserts by
      // ordinal so nothing depends on this, but a write whose statement order varies with the request is a
      // write nobody can replay from a log.
      .sort((left, right) => left.ordinal - right.ordinal);
    const ladder = orderTiers(
      writes.map((tier) => ({
        id:
          projection.tiers.find((current) => current.ordinal === tier.ordinal)?.id ?? randomUUID(),
        ordinal: tier.ordinal,
        code: tier.code,
        codeLength: tier.codeLength,
        isPostingCapable: tier.isPostingCapable,
      }))
    );

    assertChartLadder(ladder, ladder.length);
    assertTierRemovalAllowed({
      current: projection.tiers,
      next: ladder,
      ordinalsInUse: [...new Set(projection.accounts.map((account) => account.tierOrdinal))],
    });

    const outbox = this.audit.buildOutboxPayload(actor, {
      action: FINANCIAL_CHART_AUDIT_ACTION.UPDATE_LADDER,
      resource: FINANCIAL_AUDIT_RESOURCE.SETTINGS,
      resourceId: versionId,
      oldValue: { ladder: ladderShape(projection.tiers) },
      newValue: { ladder: ladderShape(ladder) },
      changedFields: ['ladder'],
    });

    const result = await this.repository.writeLadder(actor.tenantId, versionId, writes, outbox);
    if (result.status !== 'written') throw missingChart(versionId);
    return toChartView(result.value);
  }

  /**
   * Creates ONE account — §4.1's «the identity is permanent, the row is version-scoped», and the only
   * place an account becomes real.
   *
   * THE TIER IS DERIVED, NEVER STATED: §4.3 row 2 says an account's tier is its parent's plus one, and
   * §7.4 says the tier is «مشتق و فقط-خواندنی». §4.4.1's DTO lists a `tierId`, and this service does not
   * accept one — a stated tier could disagree with the parent chain, which is precisely the
   * inconsistency the derivation exists to make impossible. A tier-1 account has no parent, so the
   * derivation is total.
   *
   * THE IDENTITY ID IS MINTED HERE, so the id C1 reasons about IS the id the identity row receives; the
   * ROW id is minted here too, which is what lets the parent link and the `codePath` be computed in one
   * pass and written in one statement.
   *
   * EVERY RULE IS C1's: `assertDraftClean` evaluates the WHOLE prospective chart — the new account
   * included — with the same function the report renders, so an accepted write is a write whose report
   * is clean. Nothing about placement, codes, nature, aggregate/posting flags or the control obligation
   * is re-implemented here.
   */
  async addAccount(
    actor: FinancialActor,
    versionId: string,
    input: FinancialChartAccountCreateInput
  ): Promise<FinancialChartView> {
    const record = await this.requireChart(actor, versionId);
    assertDraft(record.version);

    const projection = toProjection(record);
    const stableId = randomUUID();
    const accountId = randomUUID();
    const parentStableId = input.parentStableId ?? null;
    const parent =
      parentStableId === null ? null : (projection.byStableId.get(parentStableId) ?? null);
    const tierOrdinal = parent === null ? 1 : parent.tierOrdinal + 1;
    const chain = parent === null ? null : resolveAccountChain(projection.byStableId, parent);

    const account: FinancialChartAccountInput = {
      stableId,
      accountId,
      code: normalizeAccountCode(input.code, 'code'),
      tierOrdinal,
      parentStableId,
      nature:
        input.nature === undefined
          ? // §4.3 row 7's inheritance, applied to an OMITTED value only: a stated nature still reaches
            // C1, so a stated one that disagrees with the tier-1 ancestor is refused as
            // `..._NATURE_CONFLICT` rather than quietly replaced here.
            (chain?.rootNature ?? missingNatureFor(stableId, parent !== null))
          : normalizeNature(input.nature),
      isPosting: input.isPosting ?? false,
      isControl: input.isControl ?? false,
      isAggregate: input.isAggregate ?? false,
      isActive: true,
      requiredDimensionRules: 0,
    };

    const prospectiveAccounts = orderAccounts([...projection.accounts, account]);
    assertDraftClean(structureInputOf(record, projection, { accounts: prospectiveAccounts }));

    const prospective: FinancialChartProjection = {
      tiers: projection.tiers,
      accounts: prospectiveAccounts,
      byStableId: new Map(prospectiveAccounts.map((row) => [row.stableId, row])),
    };
    const codePath = computedCodePaths(prospective, [stableId])[stableId];
    if (codePath === undefined) {
      refuseChartRule({
        code: FINANCIAL_CHART_ERROR.TIER_MISMATCH,
        message: `Account "${account.code}" has no resolvable chain, so it has no codePath; nothing was written.`,
        stableId,
      });
    }

    const outbox = this.audit.buildOutboxPayload(actor, {
      action: FINANCIAL_CHART_AUDIT_ACTION.ACCOUNT_CREATE,
      resource: FINANCIAL_AUDIT_RESOURCE.SETTINGS,
      resourceId: versionId,
      newValue: {
        versionId,
        stableId,
        accountId,
        code: account.code,
        title: requiredText(input.title, 'title', 200),
        parentStableId,
        tierOrdinal,
        nature: account.nature,
        codePath,
      },
    });

    const write: FinancialChartAccountWriteInput = {
      accountId,
      stableId,
      tierOrdinal,
      parentStableId,
      code: account.code,
      title: requiredText(input.title, 'title', 200),
      codePath,
      nature: account.nature,
      isPosting: account.isPosting,
      isControl: account.isControl,
      isAggregate: account.isAggregate,
      notes: optionalText(input.notes, 'notes', 500),
    };

    const result = await this.repository.createAccount(
      actor.tenantId,
      versionId,
      actor.userId,
      write,
      outbox
    );
    if (result.status !== 'written') throw missingChart(versionId);
    return toChartView(result.value);
  }

  /**
   * Edits ONE account — §4.7's table of what may change inside a draft, in one transaction.
   *
   * THE ORDER IS THE DESIGN, and each step belongs to a different owner:
   *   1. the version must be a `DRAFT` (409) — publish immutability;
   *   2. `:stableId` resolves THROUGH this version's rows, so a foreign or absent identity is a 404 and
   *      never a 403 (§4.4.1 — a probe must learn nothing);
   *   3. a REPARENT passes §4.3 row 9 first (`assertReparentAllowed`: no cycle, no cross-tier move), with
   *      the descendant set `collectDescendants` computes — and the parent must RESOLVE for that rule to
   *      run at all, because an unresolvable parent is the PLACEMENT rule's fact, not the cycle rule's;
   *   4. a CODE CHANGE is a RE-POINT, so §4.3 row 11 is consulted (`assertAccountOperationAllowed`): an
   *      account with posted ledger rows may be deactivated but never re-pointed onto another code. FS-4
   *      owns the ledger and supplies the count; FS-2A has no ledger, so the count is 0 — the rule's
   *      checking site exists and is exercised, which is what makes FS-4's task one line rather than a
   *      rediscovery;
   *   5. the WHOLE prospective chart passes `assertDraftClean` — C1's own report over the tree as it will
   *      be, with the moved account in its new place;
   *   6. the `codePath` of the account AND of its subtree is recomputed with `buildCodePath` over the
   *      prospective chains, and both travel to the repository, which writes them in the same
   *      transaction as the row.
   */
  async updateAccount(
    actor: FinancialActor,
    versionId: string,
    stableId: string,
    input: FinancialChartAccountUpdateInput
  ): Promise<FinancialChartView> {
    const record = await this.requireChart(actor, versionId);
    assertDraft(record.version);

    const projection = toProjection(record);
    const current = projection.byStableId.get(stableId);
    if (current === undefined) throw missingAccount(versionId, stableId);
    const currentRow = record.accounts.find((row) => row.accountIdentityId === stableId);

    const parentStableId =
      input.parentStableId === undefined ? current.parentStableId : input.parentStableId;
    const parent =
      parentStableId === null ? null : (projection.byStableId.get(parentStableId) ?? null);

    if (input.parentStableId !== undefined && parentStableId !== null && parent !== null) {
      assertReparentAllowed({
        stableId,
        tierOrdinal: current.tierOrdinal,
        nextParentStableId: parentStableId,
        nextParentTierOrdinal: parent.tierOrdinal,
        descendants: collectDescendants(projection.accounts, stableId),
      });
    }

    const nextCode =
      input.code === undefined ? current.code : normalizeAccountCode(input.code, 'code');
    if (nextCode !== current.code) {
      assertAccountOperationAllowed({ stableId, operation: 'REPOINT', postedEntryCount: 0 });
    }

    const next: FinancialChartAccountInput = {
      ...current,
      code: nextCode,
      parentStableId,
      nature: input.nature === undefined ? current.nature : normalizeNature(input.nature),
      isPosting: input.isPosting ?? current.isPosting,
      isControl: input.isControl ?? current.isControl,
      isAggregate: input.isAggregate ?? current.isAggregate,
    };
    const prospectiveAccounts = orderAccounts(
      projection.accounts.map((row) => (row.stableId === stableId ? next : row))
    );
    assertDraftClean(structureInputOf(record, projection, { accounts: prospectiveAccounts }));

    const prospective: FinancialChartProjection = {
      tiers: projection.tiers,
      accounts: prospectiveAccounts,
      byStableId: new Map(prospectiveAccounts.map((row) => [row.stableId, row])),
    };

    // A path moves when the CODE or the TREE POSITION moves — the two things a `codePath` is made of. An
    // edit that changes neither (a title, a flag, a note) rewrites nothing, which is why this branch
    // exists at all: an unconditional rewrite would touch every descendant for a typo.
    const pathMoves = nextCode !== current.code || parentStableId !== current.parentStableId;
    let codePath: string | undefined;
    let descendantCodePaths: Record<string, string> | undefined;
    if (pathMoves) {
      const subtree = collectDescendants(prospectiveAccounts, stableId);
      const paths = computedCodePaths(prospective, [stableId, ...subtree]);
      codePath = paths[stableId];
      const moved = Object.fromEntries(Object.entries(paths).filter(([id]) => id !== stableId));
      // ONLY SENT WHEN SOMETHING MOVED BESIDE THE ACCOUNT ITSELF: an empty object would be an argument
      // that says "rewrite nothing", and a caller reading this file has to be able to tell the two apart.
      descendantCodePaths = Object.keys(moved).length === 0 ? undefined : moved;
      if (codePath === undefined) {
        refuseChartRule({
          code: FINANCIAL_CHART_ERROR.TIER_MISMATCH,
          message: `Account "${nextCode}" has no resolvable chain, so its codePath cannot be computed; nothing was written.`,
          stableId,
        });
      }
    }

    const nextTitle = input.title === undefined ? null : requiredText(input.title, 'title', 200);
    const before = currentRow === undefined ? null : accountSnapshot(currentRow);
    // THE COMPARISON USES THE SAME KEY NAMES ON BOTH SIDES, and that is why this is the parent's ROW id
    // rather than its stable id: `accountSnapshot` reads a row, so «what changed» can only be computed
    // between two objects that describe the same things. The stable id still travels in the event.
    const nextParentRow =
      parentStableId === null
        ? null
        : (record.accounts.find((row) => row.accountIdentityId === parentStableId)?.id ?? null);
    const after = {
      code: nextCode,
      title: nextTitle ?? currentRow?.title ?? null,
      parentAccountId: nextParentRow,
      nature: next.nature,
      isPosting: next.isPosting,
      isControl: next.isControl,
      isAggregate: next.isAggregate,
      codePath: codePath ?? currentRow?.codePath ?? null,
    };
    const outbox = this.audit.buildOutboxPayload(actor, {
      action: FINANCIAL_CHART_AUDIT_ACTION.ACCOUNT_UPDATE,
      resource: FINANCIAL_AUDIT_RESOURCE.SETTINGS,
      resourceId: versionId,
      oldValue: before ?? undefined,
      newValue: { versionId, stableId, parentStableId, ...after },
      changedFields: before === null ? undefined : changedFields(before, after),
    });

    const result = await this.repository.updateAccount(
      actor.tenantId,
      versionId,
      stableId,
      {
        ...(input.code === undefined ? {} : { code: nextCode }),
        ...(nextTitle === null ? {} : { title: nextTitle }),
        ...(input.parentStableId === undefined ? {} : { parentStableId }),
        ...(input.nature === undefined ? {} : { nature: next.nature }),
        ...(input.isPosting === undefined ? {} : { isPosting: next.isPosting }),
        ...(input.isControl === undefined ? {} : { isControl: next.isControl }),
        ...(input.isAggregate === undefined ? {} : { isAggregate: next.isAggregate }),
        ...(input.notes === undefined ? {} : { notes: optionalText(input.notes, 'notes', 500) }),
        ...(codePath === undefined ? {} : { codePath }),
        ...(descendantCodePaths === undefined ? {} : { descendantCodePaths }),
      },
      outbox
    );
    if (result.status !== 'written') throw missingChart(versionId);
    return toChartView(result.value);
  }

  /**
   * Deactivates ONE account — §4.3 row 10's refusal, and §4.3 row 10's promise: «حذف هیچوقت پیشنهاد
   * نمیشود», so an account that must stop being used is switched off and its history stays resolvable.
   *
   * THE REFUSAL IS `countActiveDescendants`, NOT "has descendants": an account whose only descendants are
   * already inactive may be deactivated, because the rule refuses leaving LIVE accounts behind, not
   * leaving rows behind. Deleting is not offered at all — this service has no delete operation, and the
   * schema's `ON DELETE RESTRICT` is what makes that a database fact rather than a convention.
   */
  async deactivateAccount(
    actor: FinancialActor,
    versionId: string,
    stableId: string
  ): Promise<FinancialChartView> {
    return this.setActive(actor, versionId, stableId, false);
  }

  /**
   * Reactivates ONE account.
   *
   * WHAT "WHERE PERMITTED" MEANS HERE, stated rather than implied: the version must be a `DRAFT`, the
   * identity must resolve in THIS version, and the account must actually be inactive. No rule of §4.3 is
   * consulted, because none of them mentions reactivation — and C2 will not invent a twenty-first chart
   * code to refuse something the plan never refused. ONE CONSEQUENCE IS THEREFORE PUT ON THE RECORD: an
   * account may be reactivated while an ANCESTOR is still inactive, because no §4.3 rule forbids that tree
   * shape and this phase does not pretend one exists. It is listed as an open point for 2B/C3 in the C2
   * report instead of being papered over with a code that means something else.
   */
  async reactivateAccount(
    actor: FinancialActor,
    versionId: string,
    stableId: string
  ): Promise<FinancialChartView> {
    return this.setActive(actor, versionId, stableId, true);
  }

  /**
   * The ONE flip both directions go through, so the two acts cannot drift apart.
   *
   * AN ALREADY-SET FLAG IS AN IDEMPOTENT NO-OP: the second call writes nothing and records nothing,
   * because an audit event for a change that did not happen is exactly the kind of statement this project
   * removes. The caller still receives the same view — "it is off" is the answer both times.
   */
  private async setActive(
    actor: FinancialActor,
    versionId: string,
    stableId: string,
    isActive: boolean
  ): Promise<FinancialChartView> {
    const record = await this.requireChart(actor, versionId);
    assertDraft(record.version);

    const projection = toProjection(record);
    const current = projection.byStableId.get(stableId);
    if (current === undefined) throw missingAccount(versionId, stableId);
    const currentRow = record.accounts.find((row) => row.accountIdentityId === stableId);
    if (current.isActive === isActive) return toChartView(record);

    if (!isActive) {
      assertDeactivationAllowed({
        stableId,
        activeDescendantCount: countActiveDescendants(projection.accounts, stableId),
      });
    }

    const outbox = this.audit.buildOutboxPayload(actor, {
      action: isActive
        ? FINANCIAL_CHART_AUDIT_ACTION.ACCOUNT_REACTIVATE
        : FINANCIAL_CHART_AUDIT_ACTION.ACCOUNT_DEACTIVATE,
      resource: FINANCIAL_AUDIT_RESOURCE.SETTINGS,
      resourceId: versionId,
      oldValue: currentRow === undefined ? undefined : accountSnapshot(currentRow),
      newValue: {
        versionId,
        stableId,
        isActive,
        code: current.code,
        codePath: currentRow?.codePath ?? null,
      },
      changedFields: ['isActive'],
    });

    const result = await this.repository.setAccountActive(
      actor.tenantId,
      versionId,
      stableId,
      isActive,
      outbox
    );
    if (result.status !== 'written') throw missingChart(versionId);
    return toChartView(result.value);
  }
}
