import Shell from '../../../components/Shell';
import EmailsList from '../../../components/mail/EmailsList';

export const metadata = { title: 'Emails | Flathead Rapids Marketing' };

export default function Page() {
  return (
    <Shell>
      <EmailsList />
    </Shell>
  );
}
