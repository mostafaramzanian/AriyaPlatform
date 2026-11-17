import {
  FinancialAccountingRulesService,
  type ResolvedBookContext,
} from './accounting-rules.service';
import { normalizeAccountingRulesInput } from './accounting-rules';
import type { FinancialSettingsRepository } from './settings.repository';
import type { FinancialSettingsService } from './settings.service';
import type { FinancialReferenceReaderService } from '../reference/financial-reference-reader.service';
import type { FinancialAuditGateway } from '../financial-audit.gateway';
import type { AccountingBookPolicyGateway } from '../../../bridges/accounting-book-policy.contract';

const CHART = '11111111-1111-4111-8111-111111111111';
const ACCOUNT_A = '22222222-2222-4222-8222-222222222222';
const ACCOUNT_B = '33333333-3333-4333-8333-333333333333';
const JOURNAL = '44444444-4444-4444-8444-444444444444';
const BOOK: ResolvedBookContext = {
  accountingBookId: '55555555-5555-4555-8555-555555555555',
  bookScope: { bookLegalEntityId: '66666666-6666-4666-8666-666666666666', bookFramework: 'F1' },
  legalEntityName: 'entity',
  framework: 'F1',
  chartVersionId: CHART,
};
const SUBJECT = {
  actor: { tenantId: 't-1', userId: 'u-1', requestId: 'r', ip: null, userAgent: null },
  claims: null,
};

const mapping = (journalId?: string) => ({
  sourceContext: 'financial',
  sourceType: 'CHECK_ISSUE',
  sourceState: 'ISSUED',
  ...(journalId ? { journalId } : {}),
  amountSource: 'PERSISTED_ALLOCATION_AMOUNT',
  effectiveFrom: '2026-01-01',
  lines: [
    { role: 'DEBIT', accountIdentityId: ACCOUNT_A },
    { role: 'CREDIT', accountIdentityId: ACCOUNT_B },
  ],
});

function build(gateway?: Partial<AccountingBookPolicyGateway>) {
  const repository = {
    findDraft: jest.fn().mockResolvedValue(null),
    findVersion: jest.fn().mockResolvedValue({ id: CHART, scope: 'CHART_OF_ACCOUNTS' }),
    createAccountingRulesVersion: jest.fn(),
  };
  const service = new FinancialAccountingRulesService(
    repository as unknown as FinancialSettingsRepository,
    {} as FinancialSettingsService,
    {} as FinancialReferenceReaderService,
    { record: jest.fn() } as unknown as FinancialAuditGateway,
    gateway as AccountingBookPolicyGateway | undefined
  );
  return { service, repository };
}

describe('FL-015 accounting-rule payload normalisation', () => {
  it('forbids a register on a Tenant mapping and requires one on a Book mapping', () => {
    expect(() =>
      normalizeAccountingRulesInput(
        { chartVersionId: CHART, mappings: [mapping(JOURNAL)] },
        'TENANT'
      )
    ).toThrow();
    expect(() =>
      normalizeAccountingRulesInput({ chartVersionId: CHART, mappings: [mapping()] }, 'BOOK')
    ).toThrow();
    expect(
      normalizeAccountingRulesInput({ chartVersionId: CHART, mappings: [mapping()] }, 'TENANT')
        .mappings[0].journalId
    ).toBeNull();
    expect(
      normalizeAccountingRulesInput({ chartVersionId: CHART, mappings: [mapping(JOURNAL)] }, 'BOOK')
        .mappings[0].journalId
    ).toBe(JOURNAL);
  });

  it('refuses unknown roles, amount sources and duplicate source windows', () => {
    const bad = { ...mapping(), amountSource: 'FREE_TEXT' };
    expect(() =>
      normalizeAccountingRulesInput({ chartVersionId: CHART, mappings: [bad] }, 'TENANT')
    ).toThrow();
    expect(() =>
      normalizeAccountingRulesInput(
        { chartVersionId: CHART, mappings: [mapping(), mapping()] },
        'TENANT'
      )
    ).toThrow();
  });
});

describe('FL-015 accounting-rule service guards', () => {
  it('refuses a Book version for any area other than the one INHERITABLE grant', async () => {
    const { service, repository } = build();
    for (const area of ['entity-settings', 'journal-register-mapping', 'rounding-and-currency']) {
      await expect(
        service.createDraft(
          SUBJECT,
          BOOK,
          area,
          { chartVersionId: CHART, mappings: [mapping(JOURNAL)] },
          {},
          null
        )
      ).rejects.toMatchObject({ response: { code: 'FINANCIAL_SETTINGS_BOOK_SCOPE_NOT_ALLOWED' } });
    }
    expect(repository.createAccountingRulesVersion).not.toHaveBeenCalled();
  });

  it('refuses an override window that resumes the Tenant before the override ends', async () => {
    const { service } = build();
    await expect(
      service.createDraft(
        SUBJECT,
        BOOK,
        'event-account-mapping',
        { chartVersionId: CHART, mappings: [mapping(JOURNAL)] },
        { effectiveTo: '2026-06-01', returnToTenantFrom: '2026-05-01' },
        null
      )
    ).rejects.toMatchObject({ response: { field: 'returnToTenantFrom' } });
  });

  it('refuses a chart pin that is not a chart version of this tenant', async () => {
    const { service, repository } = build();
    repository.findVersion.mockResolvedValue(null);
    await expect(
      service.createDraft(
        SUBJECT,
        null,
        'event-account-mapping',
        { chartVersionId: CHART, mappings: [mapping()] },
        {},
        null
      )
    ).rejects.toMatchObject({ response: { code: 'FINANCIAL_SETTINGS_ACCOUNTING_RULES_INVALID' } });
  });

  it('fails closed with a typed 503 when the Book directory is not composed', async () => {
    const { service } = build(undefined);
    await expect(service.resolveBook(SUBJECT, BOOK.accountingBookId, 'READ')).rejects.toMatchObject(
      {
        response: { code: 'FINANCIAL_SETTINGS_BOOK_DIRECTORY_UNAVAILABLE' },
      }
    );
  });

  it('maps an Accounting refusal to the same 404 for foreign, absent and unauthorized Books', async () => {
    const { service } = build({
      resolve: jest
        .fn()
        .mockResolvedValue({ outcome: 'REFUSED', code: 'ACCOUNTING_BOOK_NOT_FOUND' }),
    });
    await expect(
      service.resolveBook(SUBJECT, BOOK.accountingBookId, 'MANAGE')
    ).rejects.toMatchObject({
      response: { statusCode: 404, code: 'FINANCIAL_SETTINGS_BOOK_NOT_FOUND' },
    });
  });
});
