import AccountingSubledgerView from '@/components/financial/accounting/AccountingSubledgerView';

export const metadata = { title: 'حساب‌های پرداختنی', robots: { index: false, follow: false } };

export default function FinancialApPage() {
  return <AccountingSubledgerView side="ap" />;
}
