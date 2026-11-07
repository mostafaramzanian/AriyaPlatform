import { CommerceSupplierListView } from '@/components/commerce/CommerceSupplierListView';

export const metadata = {
  title: 'تأمین‌کنندگان',
  robots: { index: false, follow: false },
};

export default function AdminCommerceSuppliersPage() {
  return <CommerceSupplierListView />;
}
