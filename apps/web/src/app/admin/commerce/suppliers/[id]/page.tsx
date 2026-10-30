import { CommerceSupplierDetailView } from '@/components/commerce/CommerceSupplierDetailView';

export const metadata = {
  title: 'جزئیات تأمین‌کننده',
  robots: { index: false, follow: false },
};

export default async function AdminCommerceSupplierDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <CommerceSupplierDetailView supplierId={id} />;
}
