import Shell from '../../../components/Shell';
import SendsPage from '../../../components/mail/SendsPage';

export const metadata = { title: 'Sends | Flathead Rapids Marketing' };

export default function Page() {
  return (
    <Shell>
      <SendsPage />
    </Shell>
  );
}
