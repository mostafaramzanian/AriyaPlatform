import { HrMissionWorkspaceView } from '@/components/hr/HrRequestWorkspaceView';

export const metadata = {
  title: 'ماموریت‌ها',
  robots: { index: false, follow: false },
};

export default function AdminHrMissionsPage() {
  return <HrMissionWorkspaceView />;
}
