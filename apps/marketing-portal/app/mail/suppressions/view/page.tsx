import Shell from '../../../../components/Shell';
import RouteStub from '../../../../components/mail/RouteStub';
import { OPTED_OUT_VIEW, type StubSpec } from '../../../../lib/mail-routes';

export const metadata = { title: 'Opted-out address moved | Flathead Rapids Marketing' };

const SPEC: StubSpec = { to: OPTED_OUT_VIEW, keep: ['id'] };

export default function Page() {
  return (
    <Shell>
      <RouteStub spec={SPEC} what="opted out" />
    </Shell>
  );
}
