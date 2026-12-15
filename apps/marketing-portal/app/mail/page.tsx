import Shell from '../../components/Shell';
import MailHome from '../../components/mail/MailHome';

export const metadata = { title: 'Email overview | Flathead Rapids Marketing' };

export default function Page() {
  return (
    <Shell>
      <MailHome />
    </Shell>
  );
}
