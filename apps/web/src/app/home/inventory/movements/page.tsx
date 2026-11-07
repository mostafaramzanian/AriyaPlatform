import { InventoryMovementsView } from '@/components/inventory/InventoryMovementsView';

export const metadata = {
  title: 'دفتر گردش کالا',
  robots: { index: false, follow: false },
};

export default function AdminInventoryMovementsPage() {
  return <InventoryMovementsView />;
}
