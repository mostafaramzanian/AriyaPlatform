import { FinancialHomeView } from '@/components/financial/FinancialHomeView';

export const metadata = {
  title: 'پیشخوان مالی',
  robots: { index: false, follow: false },
};

export default function FinancialHomePage() {
  return <FinancialHomeView />;
}
