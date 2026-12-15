import Shell from '../../../../components/Shell';
import RouteStub from '../../../../components/mail/RouteStub';
import { SENDS_NEW_STUB } from '../../../../lib/mail-routes';

export const metadata = { title: 'New email | Flathead Rapids Marketing' };

// Old address of the new-send wizard. `content` becomes `template`; the steps and choices are dropped.
export default function Page() {
  return (
    <Shell>
      <RouteStub spec={SENDS_NEW_STUB} what="new email" />
    </Shell>
  );
}
