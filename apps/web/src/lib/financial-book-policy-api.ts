import { coreGet, corePost, corePut } from './core-http';
import type { FinancialConfigurationVersion } from './financial-settings-api';

/**
 * FL-015 — the accounting-rule (event→account mapping) client, Tenant and Book.
 *
 * MIRRORS `apps/api/src/modules/financial/settings/accounting-rules.controller.ts`:
 *
 *   GET  /financial/settings/books                                         (authorized Books)
 *   GET  /financial/settings/books/:bookId/effective-policy?areaKey&businessDate
 *   GET  /financial/settings/accounting-rules/versions                     (Tenant history)
 *   POST /financial/settings/accounting-rules/versions                     (Tenant draft)
 *   PUT  /financial/settings/accounting-rules/versions/:id
 *   POST /financial/settings/accounting-rules/versions/:id/{validate|approve|publish|archive}
 *   GET  /financial/settings/books/:bookId/accounting-rules/versions       (Book history)
 *   POST /financial/settings/books/:bookId/accounting-rules/versions       (Book override draft)
 *   PUT  /financial/settings/books/:bookId/accounting-rules/versions/:id
 *   POST /financial/settings/books/:bookId/accounting-rules/versions/:id/{validate|approve|publish|archive}
 *
 * The client sends an Accounting `bookId` only; the server resolves legal entity, framework and chart
 * through Accounting. No tenant, legal entity, framework or permission is ever sent from here.
 */

export interface AccountingBookIdentity {
  accountingBookId: string;
  legalEntityId: string;
  legalEntityName: string;
  framework: string;
  chartVersionId: string;
}

export interface AccountingBookListing {
  books: AccountingBookIdentity[];
  unavailable: { accountingBookId: string; code: string }[];
  nextBookId: string | null;
}

export interface AccountingRuleLineInput {
  role: 'DEBIT' | 'CREDIT';
  accountIdentityId: string;
  dimensions?: { levelIdentityId: string; valueId: string }[];
}

export interface AccountingRuleMappingInput {
  sourceContext: string;
  sourceType: string;
  sourceState: string;
  journalId?: string | null;
  ruleVersion?: string;
  amountSource: string;
  effectiveFrom: string;
  effectiveTo?: string | null;
  lines: AccountingRuleLineInput[];
}

export interface AccountingRulesDraftInput {
  areaKey: 'event-account-mapping';
  chartVersionId: string;
  mappings: AccountingRuleMappingInput[];
  effectiveTo?: string;
  returnToTenantFrom?: string;
  notes?: string;
}

export interface AccountingRulesVersion extends Omit<FinancialConfigurationVersion, 'scope'> {
  scope: 'ACCOUNTING_RULES';
  book: { legalEntityId: string; framework: string } | null;
  returnToTenantFrom: string | null;
  createdByUserId: string | null;
  accountingRules: {
    ruleContractVersion: string;
    chartVersionId: string;
    digest: string;
    mappings: (Required<Omit<AccountingRuleMappingInput, 'lines'>> & {
      lines: (AccountingRuleLineInput & { ordinal: number })[];
    })[];
  } | null;
}

export type BookPolicyResolution =
  | {
      outcome: 'RESOLVED';
      areaKey: string;
      ownership: string;
      source: 'MANDATORY' | 'BOOK' | 'TENANT';
      versionId: string | null;
      effectiveFrom: string | null;
      effectiveTo: string | null;
      resolvedForBusinessDate: string;
    }
  | {
      outcome: 'REFUSED';
      areaKey: string;
      ownership: string | null;
      code: string;
      reason: string;
      resolvedForBusinessDate: string;
    };

export interface EffectiveBookPolicy {
  book: AccountingBookIdentity & { chartAccepted: boolean };
  areaKey: string;
  ownership: string | null;
  overrideAllowed: boolean;
  businessDate: string;
  resolution: BookPolicyResolution;
  governingVersion: AccountingRulesVersion | null;
  journalRegister:
    | { outcome: 'RESOLVED'; source: 'BOOK'; journalIds: (string | null)[] }
    | { outcome: 'REFUSED'; code: string };
}

export type AccountingRulesAct = 'validate' | 'approve' | 'publish' | 'archive';

const base = (bookId: string | null) =>
  bookId
    ? `/financial/settings/books/${encodeURIComponent(bookId)}/accounting-rules/versions`
    : '/financial/settings/accounting-rules/versions';

export async function fetchAuthorizedBooks(afterBookId?: string): Promise<AccountingBookListing> {
  const suffix = afterBookId ? `?afterBookId=${encodeURIComponent(afterBookId)}` : '';
  return coreGet<AccountingBookListing>(`/financial/settings/books${suffix}`);
}

export async function fetchEffectiveBookPolicy(
  bookId: string,
  areaKey: string,
  businessDate: string
): Promise<EffectiveBookPolicy> {
  const params = new URLSearchParams({ areaKey, businessDate });
  return coreGet<EffectiveBookPolicy>(
    `/financial/settings/books/${encodeURIComponent(bookId)}/effective-policy?${params.toString()}`
  );
}

export async function fetchAccountingRuleVersions(
  bookId: string | null
): Promise<AccountingRulesVersion[]> {
  return (await coreGet<{ items: AccountingRulesVersion[] }>(base(bookId))).items;
}

export async function createAccountingRulesDraft(
  bookId: string | null,
  input: AccountingRulesDraftInput
): Promise<AccountingRulesVersion> {
  return (await corePost<{ version: AccountingRulesVersion }>(base(bookId), input)).version;
}

export async function updateAccountingRulesDraft(
  bookId: string | null,
  id: string,
  input: AccountingRulesDraftInput
): Promise<AccountingRulesVersion> {
  return (
    await corePut<{ version: AccountingRulesVersion }>(
      `${base(bookId)}/${encodeURIComponent(id)}`,
      input
    )
  ).version;
}

export async function actOnAccountingRulesVersion(
  bookId: string | null,
  id: string,
  act: AccountingRulesAct,
  effectiveFrom?: string
): Promise<AccountingRulesVersion> {
  return (
    await corePost<{ version: AccountingRulesVersion }>(
      `${base(bookId)}/${encodeURIComponent(id)}/${act}`,
      act === 'publish' ? { effectiveFrom } : undefined
    )
  ).version;
}
