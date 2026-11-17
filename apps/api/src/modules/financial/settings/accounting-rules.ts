/**
 * FL-015 — THE `ACCOUNTING_RULES` PAYLOAD: the event→account mapping a Tenant publishes and a Book may
 * override.
 *
 * WHAT THIS FILE OWNS: the wire shape, its normalisation, and the conversion into the policy engine's
 * candidate. It owns no database access and no Book identity — the repository writes, and Accounting
 * resolves the Book.
 *
 * THE REGISTER IS A BOOK FACT. A Tenant payload must not state `journalId` (Migration F's trigger refuses
 * it again at the row); a Book payload must state it. That is how the mapping inherits while the register
 * binding stays BOOK_REQUIRED.
 */
import {
  FINANCIAL_AMOUNT_SOURCE,
  FINANCIAL_EVENT_ACCOUNT_MAPPING_SCHEMA_VERSION,
  type FinancialAmountSource,
} from '../policy/financial-policy';
import type { EventAccountMappingCandidate } from '../policy/financial-policy.validation';
import { invalid } from './settings';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const KEY = /^[A-Za-z0-9_./-]{1,64}$/;
export const ACCOUNTING_RULES_MAX_MAPPINGS = 50;
export const ACCOUNTING_RULES_MAX_LINES = 20;

export interface AccountingRuleLinePayload {
  readonly role: 'DEBIT' | 'CREDIT';
  readonly accountIdentityId: string;
  readonly ordinal: number;
  readonly dimensions: readonly { readonly levelIdentityId: string; readonly valueId: string }[];
}

export interface AccountingRuleMappingPayload {
  readonly sourceContext: string;
  readonly sourceType: string;
  readonly sourceState: string;
  readonly journalId: string | null;
  readonly ruleVersion: string;
  readonly amountSource: FinancialAmountSource;
  readonly effectiveFrom: Date;
  readonly effectiveTo: Date | null;
  readonly lines: readonly AccountingRuleLinePayload[];
}

export interface AccountingRulesPayload {
  readonly ruleContractVersion: string;
  readonly chartVersionId: string;
  readonly mappings: readonly AccountingRuleMappingPayload[];
}

/** The override window a Book version states. Both are required to PUBLISH a Book override. */
export interface AccountingRulesWindow {
  readonly effectiveTo: Date | null;
  readonly returnToTenantFrom: Date | null;
}

export interface AccountingRulesInput {
  ruleContractVersion?: unknown;
  chartVersionId?: unknown;
  mappings?: unknown;
}

function text(value: unknown, field: string, pattern: RegExp = KEY): string {
  if (typeof value !== 'string' || !pattern.test(value.trim()))
    invalid(field, `${field} is not valid.`);
  return (value as string).trim();
}

export function parseDay(value: unknown, field: string): Date {
  if (typeof value !== 'string' || !DAY.test(value)) invalid(field, `${field} must be YYYY-MM-DD.`);
  const day = new Date(`${value as string}T00:00:00.000Z`);
  if (Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== value) {
    invalid(field, `${field} is not a calendar day.`);
  }
  return day;
}

/** Shape-only normalisation. Account/dimension VALIDITY is decided against the pinned chart later. */
export function normalizeAccountingRulesInput(
  input: AccountingRulesInput,
  level: 'TENANT' | 'BOOK'
): AccountingRulesPayload {
  const ruleContractVersion = text(
    input.ruleContractVersion ?? FINANCIAL_EVENT_ACCOUNT_MAPPING_SCHEMA_VERSION,
    'ruleContractVersion'
  );
  if (ruleContractVersion !== FINANCIAL_EVENT_ACCOUNT_MAPPING_SCHEMA_VERSION) {
    invalid('ruleContractVersion', 'This rule contract version is not supported.');
  }
  const chartVersionId = text(input.chartVersionId, 'chartVersionId', UUID);
  if (!Array.isArray(input.mappings) || input.mappings.length === 0) {
    invalid('mappings', 'At least one mapping is required.');
  }
  const raw = input.mappings as unknown[];
  if (raw.length > ACCOUNTING_RULES_MAX_MAPPINGS) invalid('mappings', 'Too many mappings.');

  const seen = new Set<string>();
  const mappings = raw.map((entry, index) => {
    const m = (entry ?? {}) as Record<string, unknown>;
    const at = `mappings[${index}]`;
    const sourceContext = text(m.sourceContext, `${at}.sourceContext`);
    const sourceType = text(m.sourceType, `${at}.sourceType`);
    const sourceState = text(m.sourceState, `${at}.sourceState`);
    const journalId =
      m.journalId === undefined || m.journalId === null || m.journalId === ''
        ? null
        : text(m.journalId, `${at}.journalId`, UUID);
    if (level === 'TENANT' && journalId !== null) {
      invalid(
        `${at}.journalId`,
        'A Tenant mapping cannot name a journal register; the register belongs to a Book.'
      );
    }
    if (level === 'BOOK' && journalId === null) {
      invalid(`${at}.journalId`, 'A Book mapping must name its journal register.');
    }
    const amountSource = m.amountSource as FinancialAmountSource;
    if (!FINANCIAL_AMOUNT_SOURCE.includes(amountSource))
      invalid(`${at}.amountSource`, 'Unknown amount source.');
    const effectiveFrom = parseDay(m.effectiveFrom, `${at}.effectiveFrom`);
    const effectiveTo =
      m.effectiveTo === undefined || m.effectiveTo === null
        ? null
        : parseDay(m.effectiveTo, `${at}.effectiveTo`);
    if (effectiveTo && effectiveTo.getTime() <= effectiveFrom.getTime()) {
      invalid(`${at}.effectiveTo`, 'The mapping must end after it starts.');
    }
    const key = `${sourceContext}|${sourceType}|${sourceState}|${effectiveFrom.toISOString()}`;
    if (seen.has(key)) invalid(at, 'Two mappings for the same source start on the same day.');
    seen.add(key);

    if (
      !Array.isArray(m.lines) ||
      m.lines.length < 2 ||
      m.lines.length > ACCOUNTING_RULES_MAX_LINES
    ) {
      invalid(`${at}.lines`, 'A mapping needs between 2 and 20 lines.');
    }
    const lines = (m.lines as unknown[]).map((lineEntry, lineIndex) => {
      const l = (lineEntry ?? {}) as Record<string, unknown>;
      const lineAt = `${at}.lines[${lineIndex}]`;
      if (l.role !== 'DEBIT' && l.role !== 'CREDIT')
        invalid(`${lineAt}.role`, 'Role must be DEBIT or CREDIT.');
      const dims = Array.isArray(l.dimensions) ? (l.dimensions as Record<string, unknown>[]) : [];
      return {
        role: l.role as 'DEBIT' | 'CREDIT',
        accountIdentityId: text(l.accountIdentityId, `${lineAt}.accountIdentityId`, UUID),
        ordinal: lineIndex + 1,
        dimensions: dims.map((d, dimIndex) => ({
          levelIdentityId: text(
            d?.levelIdentityId,
            `${lineAt}.dimensions[${dimIndex}].levelIdentityId`,
            UUID
          ),
          valueId: text(d?.valueId, `${lineAt}.dimensions[${dimIndex}].valueId`, UUID),
        })),
      };
    });
    return {
      sourceContext,
      sourceType,
      sourceState,
      journalId,
      ruleVersion: text(
        m.ruleVersion ?? chartVersionId,
        `${at}.ruleVersion`,
        /^[A-Za-z0-9_./:-]{1,128}$/
      ),
      amountSource,
      effectiveFrom,
      effectiveTo,
      lines,
    };
  });
  return { ruleContractVersion, chartVersionId, mappings };
}

const iso = (day: Date | null): string | null => (day ? day.toISOString().slice(0, 10) : null);

/**
 * The policy engine's candidate for one stored mapping. A Tenant mapping has no register, so the
 * validator receives a placeholder flag via `journalId: ''` only when the caller asked to skip the
 * register check — see `validateAccountingRules` in the service.
 */
export function toCandidate(mapping: AccountingRuleMappingPayload): EventAccountMappingCandidate {
  return {
    schemaVersion: FINANCIAL_EVENT_ACCOUNT_MAPPING_SCHEMA_VERSION,
    sourceContext: mapping.sourceContext,
    sourceType: mapping.sourceType,
    sourceState: mapping.sourceState,
    journalId: mapping.journalId ?? '',
    ruleVersion: mapping.ruleVersion,
    amountSource: mapping.amountSource,
    effectiveFrom: iso(mapping.effectiveFrom)!,
    effectiveTo: iso(mapping.effectiveTo),
    rounding: null,
    lines: mapping.lines.map((line) => ({
      role: line.role,
      accountIdentityId: line.accountIdentityId,
      dimensions: line.dimensions,
    })),
  };
}

export { iso as isoDay };
