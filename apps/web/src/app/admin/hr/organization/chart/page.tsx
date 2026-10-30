import * as React from 'react';
import { HrOrganizationChartStudio } from '@/components/hr/HrOrganizationChartStudio';

export const metadata = {
  title: 'استودیو چارت سازمانی',
  robots: { index: false, follow: false },
};

export default function AdminHrOrganizationChartPage() {
  return (
    <React.Suspense>
      <HrOrganizationChartStudio />
    </React.Suspense>
  );
}
