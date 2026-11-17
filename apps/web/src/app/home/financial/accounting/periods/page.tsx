import AccountingPeriodsView from '@/components/financial/accounting/AccountingPeriodsView';

export const metadata = { title: 'دوره‌های مالی', robots: { index: false, follow: false } };

export default function FinancialPeriodsPage() {
  return <AccountingPeriodsView />;
}
