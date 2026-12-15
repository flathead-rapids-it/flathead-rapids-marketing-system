'use client';

// Email | Overview | Emails | Templates | Reports | Settings
import { TabStrip } from '../people/AreaTabs';
import { MAIL_TABS } from '../../lib/mail-routes';

export default function MailTabs({ path }: { path: string | null }) {
  return <TabStrip area="Email" tabs={MAIL_TABS} path={path} />;
}
