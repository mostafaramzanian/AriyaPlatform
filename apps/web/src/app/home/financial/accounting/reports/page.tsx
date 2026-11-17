import AccountingReportsView from '@/components/financial/accounting/AccountingReportsView';

export const metadata = { title: 'گزارش‌های دفتر کل', robots: { index: false, follow: false } };

export default function FinancialReportsPage() {
  return <AccountingReportsView />;
}
