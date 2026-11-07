import { CoreTrashView } from '@/components/core/CoreTrashView';

export const metadata = {
  title: 'سطل زباله',
  robots: { index: false, follow: false },
};

export default function TrashPage() {
  return <CoreTrashView />;
}
