import Shell from '../../../components/Shell';
import ReportsList from '../../../components/mail/ReportsList';

export const metadata = { title: 'Reports | Flathead Rapids Marketing' };

export default function Page() {
  return (
    <Shell>
      <ReportsList />
    </Shell>
  );
}
