import { InventoryTransfersView } from '@/components/inventory/InventoryTransfersView';

export const metadata = {
  title: 'انتقال بین انبار‌ها',
  robots: { index: false, follow: false },
};

export default function AdminInventoryTransfersPage() {
  return <InventoryTransfersView />;
}
