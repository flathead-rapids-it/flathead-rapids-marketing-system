'use client';

import { useMemo } from 'react';
import { useApi } from '../Shell';
import { LoadState, PeoplePage, card, muted, useLoad } from './parts';
import { peopleApi } from '../../lib/people-api';

export const HUB_LINKS: { href: string; title: string; text: string }[] = [
  { href: '/people/', title: 'People', text: 'Players, parents and guardians, their email addresses and who is linked to whom.' },
  { href: '/people/teams/', title: 'Teams', text: 'Rosters for each team, and copying a roster into a new season.' },
  { href: '/people/seasons/', title: 'Seasons', text: 'The dates teams belong to.' },
  { href: '/people/groups/', title: 'Groups and segments', text: 'Lists of people to mail, with a count before anything is sent.' },
  { href: '/people/import/', title: 'Import people', text: 'Add many people from a CSV file. You see the result before anything is saved.' },
];

export const MAIL_LINKS: { href: string; title: string; text: string }[] = [
  { href: '/mail/templates/', title: 'Templates and messages', text: 'The look of an email and the words in it, with a phone and desktop preview and checks.' },
  { href: '/mail/suppressions/', title: 'Opted-out addresses', text: 'Who stopped mail, why, and which addresses bounced.' },
  { href: '/mail/settings/', title: 'Mail settings', text: 'Postal address, time zone, sending mode and the kill switch.' },
];

/** The Mail home. Sends, templates and reports come in a later update; today it leads to the people data they will use. */
export default function MailHub() {
  const shared = useApi();
  const api = useMemo(() => peopleApi(shared), [shared]);
  const sup = useLoad(() => api.suppressionCount(), [api]);
  return (
    <PeoplePage title="Mail" linkParams={{}}>
      <p className={muted}>Get the people and addresses right first. Sending and reports will appear here later.</p>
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
