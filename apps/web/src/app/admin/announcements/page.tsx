import { AnnouncementsView } from '@/components/core/CoreAnnouncements';

export const metadata = {
  title: 'اطلاعیه‌های سازمان',
  robots: { index: false, follow: false },
};

export default function AdminAnnouncementsPage() {
  return <AnnouncementsView />;
}
