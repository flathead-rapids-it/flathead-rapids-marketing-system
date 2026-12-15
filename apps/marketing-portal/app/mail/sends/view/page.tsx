import Shell from '../../../../components/Shell';
import RouteStub from '../../../../components/mail/RouteStub';
import { EMAIL_VIEW } from '../../../../lib/mail-routes';

export const metadata = { title: 'Email | Flathead Rapids Marketing' };

// Old address of the email page. id, size and review are kept as they are.
const STUB = { to: EMAIL_VIEW, keep: ['id', 'size', 'review'] };

export default function Page() {
  return (
    <Shell>
      <RouteStub spec={STUB} what="the email" />
    </Shell>
  );
}
