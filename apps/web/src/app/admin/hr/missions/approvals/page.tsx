import { permanentRedirect } from 'next/navigation';

export default function AdminHrMissionApprovalsPage() {
  permanentRedirect('/admin/hr/missions?tab=approvals');
}
