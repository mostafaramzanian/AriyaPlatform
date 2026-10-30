import { permanentRedirect } from 'next/navigation';

export default function AdminHrMissionTeamPage() {
  permanentRedirect('/admin/hr/missions?tab=team');
}
