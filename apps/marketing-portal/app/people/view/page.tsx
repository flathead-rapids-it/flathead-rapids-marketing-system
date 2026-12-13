import Shell from '../../../components/Shell';
import PersonView from '../../../components/people/PersonView';

export const metadata = { title: 'Person | Flathead Rapids Marketing' };

export default function Page() {
  return (
    <Shell>
      <PersonView />
    </Shell>
  );
}
