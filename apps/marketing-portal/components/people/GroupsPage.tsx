'use client';

import { useMemo, useRef, useState } from 'react';
import { useApi } from '../Shell';
import IdChip from '../IdChip';
import { useQueryParam } from '../useQueryParam';
import { useReveal } from '../useReveal';
import { Alert, BusyButton, msg, secondary } from '../ui';
import { pushToast } from '../../lib/toast';
import { Badge, LoadState, Labeled, NotFoundPanel, PeoplePage, card, field, muted, useLoad } from './parts';
import PersonPicker from './PersonPicker';
import { DELIVER_LABEL, ROLE_LABEL, fullName, peopleApi, personHref, ruleFrom, ruleText, type AudiencePreview, type DeliverTo, type Group, type Segment } from '../../lib/people-api';

const COUNT_WORDS: Record<string, string> = { subjects: 'People in the audience', addresses_to_mail: 'Addresses to mail', addresses_skipped: 'Addresses skipped', players_reached: 'Players reached' };

/** What a preview says: the counts, a warning for an empty audience, and a few example addresses. Never sends anything. */
export function PreviewBox({ p }: { p: AudiencePreview }) {
  const counts = Object.entries(COUNT_WORDS).filter(([k]) => typeof p.counts?.[k] === 'number').map(([k, w]) => [w, p.counts[k]] as const);
  return (
    <div className={`${card} bg-neutral-50 dark:bg-neutral-900`} role="status" aria-label="Audience preview">
      <h3 className="font-semibold">Who would get mail on {p.as_of}</h3>
      {p.empty && <p role="alert" className="font-medium text-amber-800 dark:text-amber-200">Nobody would get mail from this.</p>}
      <dl className="grid gap-1 sm:grid-cols-2 lg:grid-cols-4">
        {counts.map(([k, v]) => <div key={k} className="rounded-md border border-neutral-300 p-2 dark:border-neutral-700"><dt className={`text-sm ${muted}`}>{k}</dt><dd className="text-xl font-semibold">{v}</dd></div>)}
      </dl>
      {p.no_reachable_address?.total > 0 && <p className="text-sm">{p.no_reachable_address.total} people have no address to mail.</p>}
      {p.only_suppressed?.total > 0 && <p className="text-sm">{p.only_suppressed.total} people only have addresses that are opted out or blocked.</p>}
      {p.warnings?.length > 0 && <ul className="text-sm">{p.warnings.map((w) => <li key={w}>{w.replace(/_/g, ' ').toLowerCase()}</li>)}</ul>}
      {!p.suppression_checked && <p className={`text-sm ${muted}`}>Opt-outs were not checked in this count.</p>}
      {p.sample?.length > 0 && <ul className="grid gap-1 text-sm">{p.sample.slice(0, 5).map((s) => <li key={s.address} className="break-all">{s.address}{s.player_first_names.length ? ` (about ${s.player_first_names.join(', ')})` : ''}</li>)}</ul>}
    </div>
  );
}

function GroupMembers({ group, api }: { group: Group; api: ReturnType<typeof peopleApi> }) {
  const members = useLoad(() => api.groupMembers(group.id), [api, group.id]);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const rows = members.data?.data ?? [];
  async function add(personId: string) {
    setBusy('add'); setErr(null);
    try { await api.addGroupMembers(group.id, [personId]); members.reload(); } catch (e) { setErr(msg(e, 'Could not add this person.')); } finally { setBusy(null); }
  }
  async function remove(personId: string) {
    setBusy(personId); setErr(null);
    try { await api.removeGroupMember(group.id, personId); members.reload(); } catch (e) { setErr(msg(e, 'Could not remove this person.')); } finally { setBusy(null); }
  }
  return (
    <div className="grid gap-3">
      <LoadState busy={members.busy} error={members.error} onRetry={members.reload} message="Loading members" />
      {!members.busy && !members.error && (rows.length === 0 ? <p className={muted}>Nobody in this group yet.</p> : (
        <ul className="grid gap-2">
          {rows.map((m) => (
            <li key={m.person_id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-neutral-300 p-3 dark:border-neutral-700">
              <a href={personHref(m.person_id)} className="inline-flex min-h-11 items-center font-medium underline underline-offset-2">{fullName(m)}</a>
              <div className="flex flex-wrap items-center gap-2"><IdChip id={m.person_id} label="Person ID" /><BusyButton variant="secondary" busy={busy === m.person_id} busyLabel="Removing…" onClick={() => remove(m.person_id)}>Remove</BusyButton></div>
            </li>
          ))}
        </ul>
      ))}
      <PersonPicker label="Add a person to this group" onPick={(p) => { void add(p.id); }} exclude={rows.map((r) => r.person_id)} />
      {busy === 'add' && <p role="status" className={`text-sm ${muted}`}>Adding…</p>}
      {err && <Alert>{err}</Alert>}
    </div>
  );
}

export default function GroupsPage() {
  const shared = useApi();
  const api = useMemo(() => peopleApi(shared), [shared]);
  const [viewParam, setView] = useQueryParam('view');
  const view = viewParam === 'segments' ? 'segments' : 'groups';
  const [openId, setOpen] = useQueryParam('open');
  const groups = useLoad(() => api.groups(), [api]);
  const segments = useLoad(() => api.segments(), [api]);
  const seasons = useLoad(() => api.seasons(), [api]);
  const teams = useLoad(() => api.teams({ status: null }), [api]);
  const gl = groups.data?.data ?? [];
  const sl = segments.data?.data ?? [];
  const open: Group | Segment | null = (view === 'groups' ? gl : sl).find((x) => x.id === openId) ?? null;

  const [name, setName] = useState('');
  const [deliver, setDeliver] = useState<DeliverTo>('contacts');
  const [rf, setRf] = useState({ team_id: '', season_id: '', age_group: '', role: '' });
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [preview, setPreview] = useState<AudiencePreview | null>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  useReveal(previewRef, preview);

  async function create() {
    setBusy('create'); setErr(null);
    try {
      if (view === 'groups') await api.createGroup({ name: name.trim(), deliver_to: deliver });
      else await api.createSegment({ name: name.trim(), deliver_to: deliver, rule: ruleFrom(rf) });
      pushToast({ text: view === 'groups' ? 'Group added.' : 'Segment added.' });
      setName(''); (view === 'groups' ? groups : segments).reload();
    } catch (e) { setErr(msg(e, 'Could not save.')); } finally { setBusy(null); }
  }
  async function count(item: Group | Segment) {
    setBusy(`p-${item.id}`); setErr(null); setPreview(null);
    try { setPreview((await api.preview(view === 'groups' ? { group_id: item.id } : { segment_id: item.id })).data); }
    catch (e) { setErr(msg(e, 'Could not count this audience.')); } finally { setBusy(null); }
  }
  const cur = view === 'groups' ? groups : segments;
  const rows = view === 'groups' ? gl : sl;
  const nameOf = (list: { id: string; name: string }[], id?: string) => list.find((x) => x.id === id)?.name;
  return (
    <PeoplePage title="Groups and segments" linkParams={{ view: view === 'groups' ? null : view, open: openId }} actions={<a href="/people/" className={`${secondary} inline-flex items-center`}>All people</a>}>
      <p className={muted}>A group is a list you keep by hand. A segment is a rule, like "everyone on U12 teams this season", that fills itself. Nothing here sends mail.</p>
      <div role="tablist" aria-label="Groups or segments" className="flex gap-1 border-b border-neutral-300 dark:border-neutral-700">
        {(['groups', 'segments'] as const).map((v) => (
          <button key={v} type="button" role="tab" aria-selected={view === v} onClick={() => { setView(v === 'groups' ? null : v); setOpen(null); setPreview(null); }}
            className={`min-h-11 px-4 text-sm font-medium ${view === v ? 'border-b-2 border-brand text-brand dark:text-sky-400' : muted}`}>{v === 'groups' ? 'Groups' : 'Segments'}</button>
        ))}
      </div>
      <LoadState busy={cur.busy} error={cur.error} onRetry={cur.reload} message={`Loading ${view}`} />
      {openId && !cur.busy && !cur.error && !open && <NotFoundPanel what={view === 'groups' ? 'group' : 'segment'} id={openId} backHref={`/people/groups/${view === 'segments' ? '?view=segments' : ''}`} backLabel={`Back to ${view}`} />}
      {!cur.busy && !cur.error && (rows.length === 0 ? <p className={`${card} ${muted}`}>No {view} yet. Add one below.</p> : (
        <ul className="grid gap-2">
          {rows.map((x) => (
            <li key={x.id} className="grid gap-2 rounded-lg border border-neutral-300 p-3 dark:border-neutral-700">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 flex-wrap items-center gap-2"><span className="text-lg font-medium">{x.name}</span><Badge tone="plain">{DELIVER_LABEL[x.deliver_to]}</Badge>{'member_count' in x && x.member_count !== undefined && <span className={`text-sm ${muted}`}>{x.member_count} people</span>}</div>
                <div className="flex flex-wrap items-center gap-2">
                  <IdChip id={x.id} label={view === 'groups' ? 'Group ID' : 'Segment ID'} />
                  {view === 'groups' && <button type="button" className={secondary} aria-expanded={openId === x.id} onClick={() => setOpen(openId === x.id ? null : x.id, 'push')}>{openId === x.id ? 'Hide members' : 'Members'}</button>}
                  <BusyButton variant="secondary" busy={busy === `p-${x.id}`} busyLabel="Counting…" onClick={() => count(x)}>Count who gets mail</BusyButton>
                </div>
              </div>
              {'rule' in x && <p className={`text-sm ${muted}`}>{ruleText(x.rule, { team: nameOf(teams.data?.data ?? [], x.rule.team_id), season: nameOf(seasons.data?.data ?? [], x.rule.season_id), group: nameOf(gl, x.rule.group_id) })}</p>}
              {view === 'groups' && openId === x.id && <GroupMembers group={x as Group} api={api} />}
            </li>
          ))}
        </ul>
      ))}
      <div ref={previewRef}>{preview && <PreviewBox p={preview} />}</div>
      {err && <Alert>{err}</Alert>}
      {!cur.error && (
        <form className={card} aria-label={view === 'groups' ? 'Add a group' : 'Add a segment'} onSubmit={(e) => { e.preventDefault(); if (name.trim()) void create(); }}>
          <h2 className="text-lg font-semibold">{view === 'groups' ? 'Add a group' : 'Add a segment'}</h2>
          <div className="grid gap-3 sm:grid-cols-2">
            <Labeled label="Name"><input className={field} value={name} onChange={(e) => setName(e.target.value)} /></Labeled>
            <Labeled label="Mail goes to"><select className={field} value={deliver} onChange={(e) => setDeliver(e.target.value as DeliverTo)}>{Object.entries(DELIVER_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Labeled>
          </div>
          {view === 'segments' && (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Labeled label="Season"><select className={field} value={rf.season_id} onChange={(e) => setRf({ ...rf, season_id: e.target.value })}><option value="">Any (today's season)</option>{(seasons.data?.data ?? []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Labeled>
              <Labeled label="Team"><select className={field} value={rf.team_id} onChange={(e) => setRf({ ...rf, team_id: e.target.value })}><option value="">Any team</option>{(teams.data?.data ?? []).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></Labeled>
              <Labeled label="Age group"><input className={field} value={rf.age_group} onChange={(e) => setRf({ ...rf, age_group: e.target.value })} placeholder="U12" /></Labeled>
              <Labeled label="Roster role"><select className={field} value={rf.role} onChange={(e) => setRf({ ...rf, role: e.target.value })}><option value="">Players</option>{Object.entries(ROLE_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Labeled>
            </div>
          )}
          <BusyButton type="submit" busy={busy === 'create'} busyLabel="Saving…" disabled={!name.trim()} className="justify-self-start">{view === 'groups' ? 'Add group' : 'Add segment'}</BusyButton>
        </form>
      )}
    </PeoplePage>
  );
}
