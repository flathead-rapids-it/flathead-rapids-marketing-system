import Shell from '../../components/Shell';
import ApprovalQueue from '../../components/objective/ApprovalQueue';

export const metadata = { title: 'Approvals | Flathead Rapids Marketing' };

export default function ApprovalsPage() {
  return (
    <Shell>
      <ApprovalQueue />
    </Shell>
  );
}
