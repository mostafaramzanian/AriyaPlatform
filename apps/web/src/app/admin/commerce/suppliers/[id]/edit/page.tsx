import { CommerceSupplierFormView } from '@/components/commerce/CommerceSupplierFormView';

export const metadata = {
  title: 'ویرایش تأمین‌کننده',
  robots: { index: false, follow: false },
};

export default async function AdminCommerceSupplierEditPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <CommerceSupplierFormView supplierId={id} />;
}
