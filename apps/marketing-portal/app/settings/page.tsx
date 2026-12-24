import Link from 'next/link';
import Shell from '../../components/Shell';
import UploadSwitch from '../../components/UploadSwitch';
import UsersRoles from '../../components/UsersRoles';
import { FEEDBACK_ADMIN_HREF } from '../../lib/feedback';

export const metadata = { title: 'Settings | Flathead Rapids Marketing' };

export default function SettingsPage() {
  return (
    <Shell>
      <UploadSwitch />
      <UsersRoles />
      <p className="p-4">
        <Link href="/settings/credentials/" className="inline-flex min-h-11 items-center font-medium underline">Credentials for every channel (admins)</Link>
      </p>
      <p className="p-4">
        <Link href={FEEDBACK_ADMIN_HREF} className="inline-flex min-h-11 items-center font-medium underline">Feedback from the team (admins)</Link>
      </p>
    </Shell>
  );
}
