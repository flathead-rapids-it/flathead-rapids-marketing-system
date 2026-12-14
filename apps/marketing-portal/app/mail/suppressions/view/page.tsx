import Shell from '../../../../components/Shell';
import SuppressionView from '../../../../components/mail/SuppressionView';

export const metadata = { title: 'Blocked address | Flathead Rapids Marketing' };

export default function Page() {
  return (
    <Shell>
      <SuppressionView />
    </Shell>
  );
}
