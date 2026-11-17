import { fireEvent, render, screen, waitFor } from '@testing-library/react';

import { FinancialBookPolicySection } from '../FinancialBookPolicySection';
import {
  actOnAccountingRulesVersion,
  fetchAccountingRuleVersions,
  fetchAuthorizedBooks,
  fetchEffectiveBookPolicy,
} from '@/lib/financial-book-policy-api';
import {
  fetchFinancialPolicyCatalogue,
  fetchFinancialPolicyOverview,
} from '@/lib/financial-policy-api';

/**
 * FL-015 — the Book policy screen renders ONLY what the server answered: the authorized Books, the
 * effective source, the governing version and the server's `can*` flags. Acts call the real client.
 */
jest.mock('@/lib/financial-book-policy-api', () => ({
  fetchAuthorizedBooks: jest.fn(),
  fetchEffectiveBookPolicy: jest.fn(),
  fetchAccountingRuleVersions: jest.fn(),
  createAccountingRulesDraft: jest.fn(),
  actOnAccountingRulesVersion: jest.fn(),
}));
jest.mock('@/lib/financial-policy-api', () => ({
  fetchFinancialPolicyCatalogue: jest.fn(),
  fetchFinancialPolicyOverview: jest.fn(),
}));

const BOOK = {
  accountingBookId: 'book-b',
  legalEntityId: 'le-1',
  legalEntityName: 'شرکت آزمایشی',
  framework: 'IFRS',
  chartVersionId: 'chart-1',
};

function version(overrides: Record<string, unknown> = {}) {
  return {
    id: 'v-book',
    scope: 'ACCOUNTING_RULES',
    versionNumber: 1,
    status: 'VALIDATED',
    effectiveFrom: null,
    effectiveTo: '2026-07-01',
    returnToTenantFrom: '2026-08-01',
    createdByUserId: 'author',
    approvedByUserId: null,
    canValidate: false,
    canApprove: true,
    canPublish: false,
    canArchive: true,
    book: { legalEntityId: 'le-1', framework: 'IFRS' },
    accountingRules: { chartVersionId: 'chart-1', digest: 'abcdef0123456789', mappings: [] },
    ...overrides,
  };
}

beforeEach(() => {
  jest
    .mocked(fetchAuthorizedBooks)
    .mockResolvedValue({ books: [BOOK], unavailable: [], nextBookId: null });
  jest
    .mocked(fetchFinancialPolicyCatalogue)
    .mockResolvedValue({ sourceEvents: [], mappingSchemaVersion: 'v1' } as never);
  jest
    .mocked(fetchFinancialPolicyOverview)
    .mockResolvedValue({ reference: { available: false, code: 'X', message: 'm' } } as never);
  jest
    .mocked(fetchAccountingRuleVersions)
    .mockImplementation(async (bookId) => (bookId ? [version()] : []) as never);
  jest.mocked(fetchEffectiveBookPolicy).mockResolvedValue({
    book: { ...BOOK, chartAccepted: true },
    areaKey: 'event-account-mapping',
    ownership: 'INHERITABLE',
    overrideAllowed: true,
    businessDate: '2026-03-01',
    resolution: {
      outcome: 'RESOLVED',
      areaKey: 'event-account-mapping',
      ownership: 'INHERITABLE',
      source: 'TENANT',
      versionId: 'v-tenant',
      effectiveFrom: '2026-01-01',
      effectiveTo: null,
      resolvedForBusinessDate: '2026-03-01',
    },
    governingVersion: version({
      id: 'v-tenant',
      versionNumber: 4,
      book: null,
      status: 'PUBLISHED',
    }),
    journalRegister: { outcome: 'REFUSED', code: 'POLICY_NO_BOOK_POLICY' },
  } as never);
  jest
    .mocked(actOnAccountingRulesVersion)
    .mockResolvedValue(version({ status: 'APPROVED' }) as never);
});

it('shows the server-resolved Book identity, the inherited source and the unresolved register', async () => {
  render(<FinancialBookPolicySection canManage />);
  expect(await screen.findByTestId('financial-book-identity')).toHaveTextContent('IFRS');
  expect(await screen.findByText('ارث‌بری از سازمان')).toBeInTheDocument();
  expect(screen.getByTestId('financial-book-effective-version')).toHaveTextContent('v-tenant');
  expect(screen.getByTestId('financial-book-journal-register')).toHaveTextContent('به ارث نمی‌رسد');
});

it('offers only the acts the server allows and calls the Book-scoped route', async () => {
  render(<FinancialBookPolicySection canManage />);
  const approve = await screen.findByRole('button', { name: 'تأیید' });
  expect(screen.queryByRole('button', { name: 'انتشار' })).not.toBeInTheDocument();
  fireEvent.click(approve);
  await waitFor(() =>
    expect(actOnAccountingRulesVersion).toHaveBeenCalledWith(
      'book-b',
      'v-book',
      'approve',
      undefined
    )
  );
});

it('renders no act at all for a reader', async () => {
  render(<FinancialBookPolicySection canManage={false} />);
  await screen.findByTestId('financial-book-rule-versions');
  expect(screen.queryByRole('button', { name: 'تأیید' })).not.toBeInTheDocument();
});
