import AccountingLedgerView from '@/components/financial/accounting/AccountingLedgerView';

export const metadata = { title: 'دفتر کل', robots: { index: false, follow: false } };

export default function FinancialAccountingPage() {
  return <AccountingLedgerView />;
}
