'use client';

// The tab strip above every Email and People page. Plain links (each tab is a page), 44 px high, scrolls sideways on a phone.
import { activeTab, PEOPLE_TABS, type AreaTab } from '../../lib/mail-routes';

export function TabStrip({ area, tabs, path }: { area: string; tabs: AreaTab[]; path: string | null }) {
  const on = activeTab(tabs, path);
  return (
    <nav aria-label={`${area} sections`} className="flex items-center gap-1 overflow-x-auto">
      <span className="shrink-0 pr-2 text-lg font-semibold">{area}</span>
      {tabs.map((t) => {
        const here = on?.key === t.key;
        return (
          <a
            key={t.key} href={t.href} aria-current={here ? 'page' : undefined}
            className={`inline-flex min-h-11 shrink-0 items-center whitespace-nowrap border-b-2 px-3 text-sm font-medium focus-visible:outline-2 focus-visible:outline-brand ${here ? 'border-brand text-brand dark:border-sky-400 dark:text-sky-400' : 'border-transparent text-neutral-600 hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-neutral-100'}`}
          >{t.label}</a>
        );
      })}
    </nav>
  );
}

/** People, Teams, Seasons, Groups, Import, Opted out. */
export default function PeopleTabs({ path }: { path: string | null }) {
  return <TabStrip area="People" tabs={PEOPLE_TABS} path={path} />;
}
