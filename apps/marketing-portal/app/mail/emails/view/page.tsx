import Shell from '../../../../components/Shell';
import SendView from '../../../../components/mail/SendView';

export const metadata = { title: 'Email | Flathead Rapids Marketing' };

export default function Page() {
  return (
    <Shell>
      <SendView />
    </Shell>
  );
}
