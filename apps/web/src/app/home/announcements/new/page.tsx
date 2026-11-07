import { CoreAnnouncementNew } from '@/components/core/CoreAnnouncementNew';

export const metadata = {
  title: 'ثبت اطلاعیه جدید',
  robots: { index: false, follow: false },
};

export default function NewAnnouncementPage() {
  return <CoreAnnouncementNew />;
}
