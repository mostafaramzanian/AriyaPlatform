import { permanentRedirect } from 'next/navigation';

export default function AdminHrMissionApprovalsPage() {
  permanentRedirect('/home/hr/missions?tab=approvals');
}
