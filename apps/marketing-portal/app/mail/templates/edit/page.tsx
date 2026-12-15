import Shell from '../../../../components/Shell';
import RouteStub from '../../../../components/mail/RouteStub';
import { TEMPLATE_LAYOUT } from '../../../../lib/mail-routes';

export const metadata = { title: 'Layout | Flathead Rapids Marketing' };

// The old layout editor address. Layout IDs keep working.
export default function Page() {
  return (
    <Shell>
      <RouteStub spec={{ to: TEMPLATE_LAYOUT, keep: ['id', 'size'] }} what="the layout" />
    </Shell>
  );
}
