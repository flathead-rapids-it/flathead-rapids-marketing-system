import Shell from '../../../../components/Shell';
import SendWizard from '../../../../components/mail/SendWizard';

export const metadata = { title: 'New send | Flathead Rapids Marketing' };

export default function Page() {
  return (
    <Shell>
      <SendWizard />
    </Shell>
  );
}
