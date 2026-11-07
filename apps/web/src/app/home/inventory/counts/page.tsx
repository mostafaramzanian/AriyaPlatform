import { InventoryCountsView } from '@/components/inventory/InventoryCountsView';

export const metadata = {
  title: 'شمارش موجودی',
  robots: { index: false, follow: false },
};

export default function AdminInventoryCountsPage() {
  return <InventoryCountsView />;
}
