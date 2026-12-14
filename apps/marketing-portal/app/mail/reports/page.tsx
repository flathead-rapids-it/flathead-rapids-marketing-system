import Shell from '../../../components/Shell';
import { ReportsPage } from '../../../components/mail/ReportView';

export const metadata = { title: 'Reports | Flathead Rapids Marketing' };

export default function Page() {
  return (
    <Shell>
      <ReportsPage />
    </Shell>
  );
}
