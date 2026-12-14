'use client';

import { useMemo } from 'react';
import { useApi } from '../Shell';
import { LoadState, PeoplePage, card, muted, useLoad, when } from './parts';
import { SendRows } from '../mail/SendsPage';
import { peopleApi } from '../../lib/people-api';
import { mailApi, modeWarning, nextScheduled, type Send } from '../../lib/mail-api';

export const HUB_LINKS: { href: string; title: string; text: string }[] = [
  { href: '/people/', title: 'People', text: 'Players, parents and guardians, their email addresses and who is linked to whom.' },
  { href: '/people/teams/', title: 'Teams', text: 'Rosters for each team, and copying a roster into a new season.' },
  { href: '/people/seasons/', title: 'Seasons', text: 'The dates teams belong to.' },
  { href: '/people/groups/', title: 'Groups and segments', text: 'Lists of people to mail, with a count before anything is sent.' },
  { href: '/people/import/', title: 'Import people', text: 'Add many people from a CSV file. You see the result before anything is saved.' },
];

export const MAIL_LINKS: { href: string; title: string; text: string }[] = [
  { href: '/mail/sends/new/', title: 'New send', text: 'Pick the kind of mail, the message and the audience. You review it before anything goes out.' },
  { href: '/mail/sends/', title: 'Sends', text: 'Every send: drafts, scheduled, going out and done.' },
  { href: '/mail/reports/', title: 'Reports', text: 'Delivered, bounced and spam reports for each send.' },
  { href: '/mail/templates/', title: 'Templates and messages', text: 'The look of an email and the words in it, with a phone and desktop preview and checks.' },
  { href: '/mail/suppressions/', title: 'Opted-out addresses', text: 'Who stopped mail, why, and which addresses bounced.' },
  { href: '/mail/settings/', title: 'Mail settings', text: 'Postal address, time zone, sending mode and the kill switch.' },
];

/** The Mail home: how sending stands, the next scheduled send, the latest sends, and the way to every other Mail page. */
export default function MailHub() {
  const shared = useApi();
  const api = useMemo(() => peopleApi(shared), [shared]);
  const mail = useMemo(() => mailApi(shared), [shared]);
  const sup = useLoad(() => api.suppressionCount(), [api]);
  const control = useLoad(() => mail.sendControl(), [mail]);
  const sends = useLoad(() => mail.sends({ page: 0 }), [mail]);
  const rows: Send[] = sends.data?.data ?? [];
  const warn = control.data ? modeWarning(control.data.data.mode) : null;
  const killed = control.data?.data.kill_switch.paused;
  const next = nextScheduled(rows);
  return (
    <PeoplePage title="Mail" linkParams={{}}>
      {control.data && (
        <div role="status" className={`${card} ${killed ? 'border-red-700' : ''}`}>
          <p className="font-medium">{killed ? 'The kill switch is ON. All sending is stopped.' : control.data.data.mode === 'off' ? 'Sending is off. Nothing is mailed.' : 'Sending can go out.'}</p>
          {warn && <p className="text-sm font-medium text-amber-800 dark:text-amber-200">{warn}</p>}
          <a href="/mail/settings/" className="inline-flex min-h-11 items-center justify-self-start text-sm underline underline-offset-2">Mail settings</a>
        </div>
      )}
      <LoadState busy={control.busy} error={control.error} onRetry={control.reload} message="Checking if sending is on" />
      {next && <p className={card}>Next scheduled send: <a className="font-medium underline underline-offset-2" href={`/mail/sends/view/?id=${encodeURIComponent(next.id)}`}>{next.name}</a>, {when(next.scheduled_at)}.</p>}
      <section className="grid gap-2" aria-label="Latest sends">
        <h2 className="text-lg font-semibold">Latest sends</h2>
        <LoadState busy={sends.busy} error={sends.error} onRetry={sends.reload} message="Loading sends" />
        {!sends.busy && !sends.error && <SendRows rows={rows.slice(0, 5)} />}
      </section>
      <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {[...MAIL_LINKS, ...HUB_LINKS].map((l) => (
          <li key={l.href} className={card}>
            <a href={l.href} className="inline-flex min-h-11 items-center text-lg font-semibold underline underline-offset-2">{l.title}</a>
            <p className={`text-sm ${muted}`}>{l.text}</p>
          </li>
        ))}
        <li className={card}>
          <h2 className="text-lg font-semibold">Opted-out and blocked addresses</h2>
          <LoadState busy={sup.busy} error={sup.error} onRetry={sup.reload} message="Counting addresses" />
          {sup.data && <p className="text-3xl font-semibold">{sup.data.total}</p>}
        </li>
      </ul>
    </PeoplePage>
  );
}
