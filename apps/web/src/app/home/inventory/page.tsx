import { InventoryHomeView } from '@/components/inventory/InventoryHomeView';

export const metadata = {
  title: 'انبار و موجودی',
  robots: { index: false, follow: false },
};

export default function AdminInventoryHomePage() {
  return <InventoryHomeView />;
}
