import { InventoryStockView } from '@/components/inventory/InventoryStockView';

export const metadata = {
  title: 'موجودی انبار',
  robots: { index: false, follow: false },
};

export default function AdminInventoryStockPage() {
  return <InventoryStockView />;
}
