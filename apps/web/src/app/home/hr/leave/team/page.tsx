import { permanentRedirect } from 'next/navigation';

export default function AdminHrLeaveTeamPage() {
  permanentRedirect('/home/hr/leave?tab=team');
}
