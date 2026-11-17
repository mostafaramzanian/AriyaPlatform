import SubledgerMoneyDetailView from '@/components/financial/accounting/SubledgerMoneyDetailView';

export const metadata = { title: 'دریافت از مشتری', robots: { index: false, follow: false } };

export default async function ArReceiptPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <SubledgerMoneyDetailView side="ar" moneyId={id} />;
}
