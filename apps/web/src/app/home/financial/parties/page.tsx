import AccountingPartiesView from '@/components/financial/accounting/AccountingPartiesView';

export const metadata = { title: 'طرف حساب‌ها', robots: { index: false, follow: false } };

export default function FinancialPartiesPage() {
  return <AccountingPartiesView />;
}
