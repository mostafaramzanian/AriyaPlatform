import TaxView from '@/components/financial/accounting/TaxView';

export const metadata = { title: 'مالیات', robots: { index: false, follow: false } };

export default function FinancialTaxPage() {
  return <TaxView />;
}
