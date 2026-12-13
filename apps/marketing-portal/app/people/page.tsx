import Shell from '../../components/Shell';
import PeopleList from '../../components/people/PeopleList';

export const metadata = { title: 'People | Flathead Rapids Marketing' };

export default function Page() {
  return (
    <Shell>
      <PeopleList />
    </Shell>
  );
}
