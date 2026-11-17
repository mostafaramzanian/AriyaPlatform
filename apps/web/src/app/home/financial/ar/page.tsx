import AccountingSubledgerView from '@/components/financial/accounting/AccountingSubledgerView';

export const metadata = { title: 'حساب‌های دریافتنی', robots: { index: false, follow: false } };

export default function FinancialArPage() {
  return <AccountingSubledgerView side="ar" />;
}
