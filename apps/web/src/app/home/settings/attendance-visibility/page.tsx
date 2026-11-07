import { HrAttendanceVisibilitySettingsView } from '@/components/hr/HrAttendanceVisibilitySettingsView';

export const metadata = {
  title: 'محدوده مشاهده تردد',
  robots: { index: false, follow: false },
};

export default function AttendanceVisibilitySettingsPage() {
  return <HrAttendanceVisibilitySettingsView />;
}
