import Link from 'next/link';
import Shell from '../../components/Shell';
import UploadSwitch from '../../components/UploadSwitch';
import UsersRoles from '../../components/UsersRoles';
import { FEEDBACK_ADMIN_HREF } from '../../lib/feedback';
import { CREDENTIALS_HREF } from '../../lib/nav';

export const metadata = { title: 'Settings | Flathead Rapids Marketing' };

export default function SettingsPage() {
  return (
    <Shell>
      <p className="p-4">
        <Link href={CREDENTIALS_HREF} className="flex min-h-11 items-center justify-between gap-3 rounded-md border border-neutral-300 px-4 py-3 font-medium dark:border-neutral-700">
          <span>Credentials for every channel</span>
          <span aria-hidden="true">›</span>
        </Link>
      </p>
      <UploadSwitch />
      <UsersRoles />
      <p className="p-4">
        <Link href={FEEDBACK_ADMIN_HREF} className="inline-flex min-h-11 items-center font-medium underline">Feedback from the team (admins)</Link>
      </p>
    </Shell>
  );
}
