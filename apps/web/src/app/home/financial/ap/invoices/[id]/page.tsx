import SubledgerInvoiceDetailView from '@/components/financial/accounting/SubledgerInvoiceDetailView';

export const metadata = { title: 'فاکتور خرید', robots: { index: false, follow: false } };

export default async function ApInvoicePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <SubledgerInvoiceDetailView side="ap" invoiceId={id} />;
}
