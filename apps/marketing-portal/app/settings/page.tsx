import Shell from '../../components/Shell';
import UploadSwitch from '../../components/UploadSwitch';
import UsersRoles from '../../components/UsersRoles';

export const metadata = { title: 'Settings | Flathead Rapids Marketing' };

export default function SettingsPage() {
  return (
    <Shell>
      <UploadSwitch />
      <UsersRoles />
    </Shell>
  );
}
