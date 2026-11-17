import { coreGet, corePost } from './core-http';

/**
 * WP-FINANCIAL-CONFIGURATION — the policy client for apps/web.
 *
 * MIRRORS THE BACKEND CONTRACT, read off
 * `apps/api/src/modules/financial/policy/financial-policy.controller.ts` before it was written:
 *
 *   GET  /financial/settings/policy/catalogue                          (the twelve areas)
 *   GET  /financial/settings/policy/overview?asOf=YYYY-MM-DD           (§8.1's dashboard)
 *   POST /financial/settings/policy/event-account-mapping/validate     (the dry run)
 *
 * WHAT IS DELIBERATELY ABSENT: every write. There is no `POST .../mappings`, no `publish`, no
 * `approve`. The durable half of this capability needs `§P§17-A`, and a client that offered a
 * Save button for a route that does not exist would be the "form that accepts values nothing
 * reads" the settings catalogue forbids. The dry run is a `POST` because it carries a structured
 * candidate; its answer says `persisted: false`, and this client renders that verbatim.
 */

/** Mirrors `FinancialPolicyAvailability`. `PREVIEW` = real engine, no durable half. */
export type FinancialPolicyAvailability = 'LIVE' | 'PREVIEW' | 'PREPARED';

/** Mirrors `FinancialPolicyClass` (§16's seven categories). */
export type FinancialPolicyClass =
  | 'TECHNICAL_PLATFORM_SETTING'
  | 'TENANT_FINANCIAL_POLICY'
  | 'LEGAL_ENTITY_POLICY'
  | 'BOOK_ACCOUNTING_POLICY'
  | 'SOURCE_EVENT_MAPPING'
  | 'INTEGRATION_RECOVERY_POLICY'
  | 'EXTERNAL_AUTHORITY_DEPENDENCY';

/** One policy area. `blockedBy` carries the dependency codes, never a paraphrase. */
export interface FinancialPolicyArea {
  key: string;
  title: string;
  description: string;
  policyClass: FinancialPolicyClass;
  owner: 'FINANCIAL' | 'ACCOUNTING' | 'CORE' | 'PLATFORM';
  scopeLevel: 'PLATFORM' | 'TENANT' | 'LEGAL_ENTITY' | 'BOOK' | 'SOURCE_EVENT';
  availability: FinancialPolicyAvailability;
  blockedBy: string[];
  managePermission: string;
  scope: string | null;
  sectionKey: string | null;
}

/** One open decision, with what it withholds and whose move it is. */
export interface FinancialPolicyDependency {
  code: string;
  title: string;
  blocks: string;
  ownerDecision: boolean;
}

/** The readiness verdict. `fullyConfigured` is server-decided; the client never recomputes it. */
export interface FinancialPolicyReadiness {
  status: 'READY' | 'INCOMPLETE' | 'BLOCKED';
  liveAreas: number;
  previewAreas: number;
  preparedAreas: number;
  openDependencies: string[];
  fullyConfigured: boolean;
}

/** A registered source event — the closed list of what Financial can emit today. */
export interface FinancialSourceEvent {
  key: string;
  title: string;
  sourceContext: string;
  sourceType: string;
  sourceState: string;
  amountSource: string;
  amountOwner: string;
  note: string;
}

export interface FinancialPolicyCatalogue {
  areas: FinancialPolicyArea[];
  dependencies: FinancialPolicyDependency[];
  readiness: FinancialPolicyReadiness;
  sourceEvents: FinancialSourceEvent[];
  /** The mapping contract version this runtime implements — a candidate must state it. */
  mappingSchemaVersion: string;
}
/** One scope's lifecycle position, with the resolver's refusal when it refused. */
export interface FinancialPolicyScopeStatus {
  scope: string;
  inForce: {
    versionId: string;
    versionNumber: number;
    effectiveFrom: string;
    effectiveTo: string | null;
  } | null;
  refusal: { code: string; message: string } | null;
  draftCount: number;
  validatedCount: number;
  publishedCount: number;
  archivedCount: number;
}

/** The published facts, or why there are none — the pickers come from here (§8.2). */
export type FinancialPolicyReference =
  | {
      available: true;
      chartVersionId: string;
      chartVersionNumber: number;
      dimensionVersionId: string;
      baseCurrencyCode: string;
      counts: { accounts: number; levels: number; values: number; rules: number };
      postingAccounts: {
        accountIdentityId: string;
        code: string;
        title: string;
        nature: 'DEBIT' | 'CREDIT';
      }[];
      dimensionLevels: {
        levelIdentityId: string;
        ordinal: number;
        code: string;
        title: string;
      }[];
      dimensionValues: {
        valueId: string;
        levelIdentityId: string;
        code: string;
        title: string;
      }[];
      truncated: boolean;
    }
  | { available: false; code: string; message: string };

/** §8.1's dashboard. */
export interface FinancialPolicyOverview {
  tenantId: string;
  asOf: string;
  readiness: FinancialPolicyReadiness;
  areas: FinancialPolicyArea[];
  dependencies: FinancialPolicyDependency[];
  scopes: FinancialPolicyScopeStatus[];
  reference: FinancialPolicyReference;
  postingIntents: {
    pending: number;
    posted: number;
    failed: number;
    oldestPendingAt: string | null;
  };
  sourceEvents: FinancialSourceEvent[];
}

/** The candidate the dry run takes. Every field is required except the optional dimension triple. */
export interface EventAccountMappingCandidateInput {
  schemaVersion: string;
  sourceContext: string;
  sourceType: string;
  sourceState: string;
  journalId: string;
  ruleVersion: string;
  amountSource: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  rounding: {
    policy: string;
    currencyCode: string;
    differenceAccountIdentityId?: string | null;
  } | null;
  lines: {
    role: 'DEBIT' | 'CREDIT';
    accountIdentityId: string;
    dimensions?: { levelIdentityId: string; valueId: string; levelOrdinal?: number }[];
  }[];
  businessDate: string;
  amount: string;
  documentCurrencyCode: string;
}

export interface FinancialPolicyFinding {
  code: string;
  field: string | null;
  message: string;
}

/** What the dry run answered. `persisted` is the literal `false` on purpose. */
export interface EventAccountMappingSimulation {
  persisted: false;
  schemaVersion: string;
  configuration: {
    versionId: string;
    versionNumber: number;
    dimensionVersionId: string;
    baseCurrencyCode: string;
  };
  ruleVersion: string;
  event: {
    key: string;
    title: string;
    sourceContext: string;
    sourceType: string;
    sourceState: string;
    amountSource: string;
    amountOwner: string;
  } | null;
  amountProvenance: {
    source: string;
    owner: string;
    value: string;
    currencyCode: string;
  } | null;
  lines: {
    role: 'DEBIT' | 'CREDIT';
    accountIdentityId: string;
    accountCode: string;
    accountTitle: string;
    debit: string;
    credit: string;
    dimensions: { levelIdentityId: string; levelOrdinal: number; valueId: string }[];
  }[];
  totals: { debit: string; credit: string; balanced: boolean };
  validation: {
    ok: boolean;
    errors: FinancialPolicyFinding[];
    warnings: FinancialPolicyFinding[];
    unverifiable: { code: string; message: string }[];
  };
  persistence: { available: false; code: string; blockedBy: string[] };
}

/** The catalogue: tenant-independent, so it can be read before anything else. */
export async function fetchFinancialPolicyCatalogue(): Promise<FinancialPolicyCatalogue> {
  return coreGet<FinancialPolicyCatalogue>('/financial/settings/policy/catalogue');
}

/** The dashboard for the caller's tenant. `asOf` is `YYYY-MM-DD`; the server defaults to today. */
export async function fetchFinancialPolicyOverview(
  asOf?: string
): Promise<FinancialPolicyOverview> {
  const suffix = asOf ? `?asOf=${encodeURIComponent(asOf)}` : '';
  return coreGet<FinancialPolicyOverview>(`/financial/settings/policy/overview${suffix}`);
}

/**
 * THE DRY RUN. Authorized by `financial.accounting.rules.manage`, and it writes nothing: the
 * response carries `persisted: false` plus the dependency codes that withhold storage.
 */
export async function validateEventAccountMappingCandidate(
  input: EventAccountMappingCandidateInput
): Promise<EventAccountMappingSimulation> {
  const response = await corePost<{ simulation: EventAccountMappingSimulation }>(
    '/financial/settings/policy/event-account-mapping/validate',
    input
  );
  return response.simulation;
}