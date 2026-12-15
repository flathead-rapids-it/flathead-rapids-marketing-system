import Shell from '../../../components/Shell';
import MailSettings from '../../../components/mail/MailSettings';

export const metadata = { title: 'Email settings | Flathead Rapids Marketing' };

export default function Page() {
  return (
    <Shell>
      <MailSettings />
    </Shell>
  );
}
