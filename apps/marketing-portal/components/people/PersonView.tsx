'use client';

import { useMemo } from 'react';
import { useApi } from '../Shell';
import { ApiError } from '../../lib/api';
import { useQueryParam } from '../useQueryParam';
import { Badge, LoadState, NotFoundPanel, PeoplePage, Tabs, useLoad } from './parts';
import { AuditTab, DetailsTab, EmailsTab, LinksTab, PhoneTab, PostalTab, RelationshipsTab, RosterTab } from './PersonTabs';
import { GENDER_LABEL, fullName, parseTab, peopleApi, type Tab } from '../../lib/people-api';

/** One person. The id and the open tab are in the address (?id=&tab=), so the page can be shared and reloaded. */
export default function PersonView() {
  const shared = useApi();
  const api = useMemo(() => peopleApi(shared), [shared]);
  const [id, , ready] = useQueryParam('id');
  const [tabParam, setTab] = useQueryParam('tab');
  const tab = parseTab(tabParam);
  const load = useLoad(() => (id ? api.person(id) : Promise.resolve(null)), [api, id]);
  const person = load.data?.data ?? null;
  const missing = ready && !id;
  const notFound = load.error instanceof ApiError && (load.error.status === 404 || load.error.status === 400) && !!load.error.code;

  const body = () => {
    if (missing) return <NotFoundPanel what="person" id="(none in the address)" backHref="/people/" backLabel="Back to People" />;
    if (notFound && id) return <NotFoundPanel what="person" id={id} backHref="/people/" backLabel="Back to People" />;
    if (!person) return <LoadState busy={load.busy || !ready} error={load.error} onRetry={load.reload} message="Loading this person" />;
    const props = { person, api, onChanged: load.reload };
    return (
      <>
        <div className="flex flex-wrap items-center gap-2">
          {person.is_player && <Badge tone="plain">Player</Badge>}
          {person.gender && <Badge tone="plain">{GENDER_LABEL[person.gender]}</Badge>}
          <Badge tone={person.status === 'active' ? 'ok' : 'warn'}>{person.status}</Badge>
        </div>
        <Tabs tab={tab} onTab={(t: Tab) => setTab(t === 'details' ? null : t, 'push')} />
        <div id="tab-panel" role="tabpanel" aria-labelledby={`tab-${tab}`} className="grid gap-4">
          {tab === 'details' && <DetailsTab key={person.updated_at} {...props} />}
          {tab === 'emails' && <EmailsTab {...props} />}
          {tab === 'phone' && <PhoneTab {...props} />}
          {tab === 'postal' && <PostalTab {...props} />}
          {tab === 'relationships' && <RelationshipsTab {...props} />}
          {tab === 'links' && <LinksTab {...props} />}
          {tab === 'roster' && <RosterTab {...props} />}
          {tab === 'audit' && <AuditTab {...props} />}
        </div>
      </>
    );
  };

  return (
    <PeoplePage title={person ? fullName(person) : 'Person'} id={id ?? undefined} idLabel="Person ID" linkParams={{ id, tab: tab === 'details' ? null : tab }}
      actions={<a href="/people/" className="inline-flex min-h-11 items-center rounded-lg border border-neutral-300 px-4 font-medium dark:border-neutral-700">All people</a>}>
      {body()}
    </PeoplePage>
  );
}
