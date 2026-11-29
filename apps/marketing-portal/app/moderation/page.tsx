import Shell from '../../components/Shell';
import ModerationQueue from '../../components/ModerationQueue';

export const metadata = { title: 'Moderation | Flathead Rapids Marketing' };

export default function ModerationPage() {
  return (
    <Shell>
      <ModerationQueue />
    </Shell>
  );
}
