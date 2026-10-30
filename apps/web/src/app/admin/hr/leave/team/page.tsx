import { permanentRedirect } from 'next/navigation';

export default function AdminHrLeaveTeamPage() {
  permanentRedirect('/admin/hr/leave?tab=team');
}
