import { InventoryWarehousesView } from '@/components/inventory/InventoryWarehousesView';

export const metadata = {
  title: 'انبار‌ها',
  robots: { index: false, follow: false },
};

export default function AdminInventoryWarehousesPage() {
  return <InventoryWarehousesView />;
}
