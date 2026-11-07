import { permanentRedirect } from 'next/navigation';

export default function AdminHrMissionTeamPage() {
  permanentRedirect('/home/hr/missions?tab=team');
}
