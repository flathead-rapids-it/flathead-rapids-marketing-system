import Shell from '../../../../components/Shell';
import RouteStub from '../../../../components/mail/RouteStub';
import { TEMPLATE_DESIGN } from '../../../../lib/mail-routes';

export const metadata = { title: 'Template | Flathead Rapids Marketing' };

// The old message editor address. Message IDs keep working.
export default function Page() {
  return (
    <Shell>
      <RouteStub spec={{ to: TEMPLATE_DESIGN, keep: ['id', 'layout', 'size'] }} what="the template" />
    </Shell>
  );
}
