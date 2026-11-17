import SubledgerMoneyDetailView from '@/components/financial/accounting/SubledgerMoneyDetailView';

export const metadata = { title: 'پرداخت به تأمین‌کننده', robots: { index: false, follow: false } };

export default async function ApPaymentPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <SubledgerMoneyDetailView side="ap" moneyId={id} />;
}
