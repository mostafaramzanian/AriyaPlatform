import { HrLeaveWorkspaceView } from '@/components/hr/HrRequestWorkspaceView';

export const metadata = {
  title: 'مرخصی‌ها',
  robots: { index: false, follow: false },
};

export default function AdminHrLeavePage() {
  return <HrLeaveWorkspaceView />;
}
