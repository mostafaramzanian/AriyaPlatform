import { CommerceSupplierFormView } from '@/components/commerce/CommerceSupplierFormView';

export const metadata = {
  title: 'ثبت تأمین‌کنندهٔ جدید',
  robots: { index: false, follow: false },
};

export default function AdminCommerceSupplierNewPage() {
  return <CommerceSupplierFormView />;
}
