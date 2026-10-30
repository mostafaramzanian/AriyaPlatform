import { permanentRedirect } from 'next/navigation';

export default function AdminHrLeaveApprovalsPage() {
  permanentRedirect('/admin/hr/leave?tab=approvals');
}
