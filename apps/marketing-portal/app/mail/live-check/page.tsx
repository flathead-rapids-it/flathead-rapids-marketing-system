import Shell from '../../../components/Shell';
import LiveCheck from '../../../components/mail/LiveCheck';

export const metadata = { title: 'Live check | Flathead Rapids Marketing' };

export default function Page() {
  return (
    <Shell>
      <LiveCheck />
    </Shell>
  );
}
