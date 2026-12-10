import Shell from '../../components/Shell';
import Today from '../../components/today/Today';

export const metadata = { title: 'Today | Flathead Rapids Marketing' };

export default function TodayPage() {
  return (
    <Shell>
      <Today />
    </Shell>
  );
}
