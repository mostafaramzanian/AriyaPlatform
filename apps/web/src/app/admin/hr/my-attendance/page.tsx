import { HrMyAttendanceView } from '@/components/hr/HrMyAttendanceView';

export const metadata = {
  title: 'حضور و غیاب من',
  robots: { index: false, follow: false },
};

export default function AdminHrMyAttendancePage() {
  return <HrMyAttendanceView />;
}
