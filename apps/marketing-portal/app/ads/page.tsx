import Shell from '../../components/Shell';
import AdsList from './_components/AdsList';

export const metadata = { title: 'Ads | Flathead Rapids Marketing' };

export default function Page() {
  return (
    <Shell>
      <AdsList />
    </Shell>
  );
}
