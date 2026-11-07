import { permanentRedirect } from 'next/navigation';

export default function AdminHrLeaveApprovalsPage() {
  permanentRedirect('/home/hr/leave?tab=approvals');
}
