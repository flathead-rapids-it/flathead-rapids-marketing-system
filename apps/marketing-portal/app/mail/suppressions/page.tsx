import Shell from '../../../components/Shell';
import RouteStub from '../../../components/mail/RouteStub';
import { OPTED_OUT, type StubSpec } from '../../../lib/mail-routes';

export const metadata = { title: 'Opted out moved | Flathead Rapids Marketing' };

const SPEC: StubSpec = { to: OPTED_OUT, keep: ['q', 'scope', 'source', 'page'] };

export default function Page() {
  return (
    <Shell>
      <RouteStub spec={SPEC} what="opted out" />
    </Shell>
  );
}
