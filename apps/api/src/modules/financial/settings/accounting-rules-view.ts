import { createHash } from 'crypto';
import type { FinancialConfigurationVersionWithPayload } from './settings.repository';

/** FL-015 — the wire view of one `ACCOUNTING_RULES` payload. */
export interface FinancialAccountingRulesView {
  ruleContractVersion: string;
  chartVersionId: string;
  /**
   * SHA-256 over the canonical payload (chart pin, contract, every mapping, line and dimension in the
   * stored order). Two reads of the same version — before and after a restart — produce the same
   * digest, and any content change produces a different one: immutable provenance without trusting a
   * timestamp.
   */
  digest: string;
  mappings: {
    sourceContext: string;
    sourceType: string;
    sourceState: string;
    journalId: string | null;
    ruleVersion: string;
    amountSource: string;
    effectiveFrom: string;
    effectiveTo: string | null;
    lines: {
      ordinal: number;
      role: string;
      accountIdentityId: string;
      dimensions: { levelIdentityId: string; valueId: string }[];
    }[];
  }[];
}

const day = (value: Date | null): string | null =>
  value ? value.toISOString().slice(0, 10) : null;

export function accountingRulesViewOf(
  version: FinancialConfigurationVersionWithPayload
): FinancialAccountingRulesView | null {
  const payload = version.accountingRulePayloads?.[0];
  if (!payload) return null;
  const canonical = {
    ruleContractVersion: payload.ruleContractVersion,
    chartVersionId: payload.chartVersionId,
    mappings: payload.mappings.map((mapping) => ({
      sourceContext: mapping.sourceContext,
      sourceType: mapping.sourceType,
      sourceState: mapping.sourceState,
      journalId: mapping.journalId ?? null,
      ruleVersion: mapping.ruleVersion,
      amountSource: mapping.amountSource,
      effectiveFrom: day(mapping.effectiveFrom)!,
      effectiveTo: day(mapping.effectiveTo),
      lines: mapping.lines.map((line) => ({
        ordinal: line.ordinal,
        role: line.role,
        accountIdentityId: line.accountIdentityId,
        dimensions: line.dimensions.map((dimension) => ({
          levelIdentityId: dimension.levelIdentityId,
          valueId: dimension.valueId,
        })),
      })),
    })),
  };
  return {
    ...canonical,
    digest: createHash('sha256').update(JSON.stringify(canonical)).digest('hex'),
  };
}
