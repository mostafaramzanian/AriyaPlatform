import SubledgerInvoiceDetailView from '@/components/financial/accounting/SubledgerInvoiceDetailView';

export const metadata = { title: 'فاکتور فروش', robots: { index: false, follow: false } };

export default async function ArInvoicePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <SubledgerInvoiceDetailView side="ar" invoiceId={id} />;
}
