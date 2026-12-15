import Shell from '../../../components/Shell';
import RouteStub from '../../../components/mail/RouteStub';
import { SENDS_STUB } from '../../../lib/mail-routes';

export const metadata = { title: 'Emails | Flathead Rapids Marketing' };

export default function Page() {
  return (
    <Shell>
      <RouteStub spec={SENDS_STUB} what="emails" />
    </Shell>
  );
}
