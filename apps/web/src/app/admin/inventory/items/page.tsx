import { InventoryItemsView } from '@/components/inventory/InventoryItemsView';

export const metadata = {
  title: 'کالا‌ها',
  robots: { index: false, follow: false },
};

export default function AdminInventoryItemsPage() {
  return <InventoryItemsView />;
}
