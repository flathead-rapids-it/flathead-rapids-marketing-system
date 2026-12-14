import Shell from '../../../components/Shell';
import SuppressionsPage from '../../../components/mail/SuppressionsPage';

export const metadata = { title: 'Opted-out addresses | Flathead Rapids Marketing' };

export default function Page() {
  return (
    <Shell>
      <SuppressionsPage />
    </Shell>
  );
}
