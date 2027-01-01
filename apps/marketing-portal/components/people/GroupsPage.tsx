'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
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

/** Edit one group or segment: name, description, Send to, archive or unarchive, and (groups only) delete after a confirm. */
export function ItemEditor({ item, kind, save, remove, onChanged }: {
  item: Group | Segment; kind: 'group' | 'segment';
  save: (b: { name?: string; description?: string | null; deliver_to?: DeliverTo; archived?: boolean }) => Promise<unknown>;
  remove?: () => Promise<unknown>; onChanged: () => void;
}) {
  const [name, setName] = useState(item.name);
  const [desc, setDesc] = useState(item.description ?? '');
  const [val, setVal] = useState<DeliverTo>(item.deliver_to);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [confirm, setConfirm] = useState(false);
  useEffect(() => { setName(item.name); setDesc(item.description ?? ''); setVal(item.deliver_to); }, [item.name, item.description, item.deliver_to]);
  const dirty = name.trim() !== item.name || desc.trim() !== (item.description ?? '') || val !== item.deliver_to;
  async function run(key: string, fn: () => Promise<unknown>, toast: string) {
    setBusy(key); setErr(null); setDone(false);
    try { await fn(); setDone(true); setConfirm(false); pushToast({ text: toast }); onChanged(); } catch (e) { setErr(msg(e, 'Could not save.')); } finally { setBusy(null); }
  }
  const touch = () => { setDone(false); setErr(null); };
  return (
    <form className="grid gap-3 rounded-md bg-neutral-50 p-3 dark:bg-neutral-900" aria-label={`Edit ${kind}`} data-edit={item.id}
      onSubmit={(e) => { e.preventDefault(); if (name.trim() && dirty) void run('save', () => save({ name: name.trim(), description: desc.trim() || null, deliver_to: val }), `${kind === 'group' ? 'Group' : 'Segment'} saved.`); }}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Labeled label="Name"><input className={field} value={name} maxLength={80} onChange={(e) => { setName(e.target.value); touch(); }} /></Labeled>
        <Labeled label="Send to">
          <select className={field} value={val} onChange={(e) => { setVal(e.target.value as DeliverTo); touch(); }}>
            {Object.entries(DELIVER_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </Labeled>
      </div>
      <Labeled label="Description"><input className={field} value={desc} maxLength={300} onChange={(e) => { setDesc(e.target.value); touch(); }} /></Labeled>
      <div className="flex flex-wrap items-center gap-2">
        <BusyButton type="submit" busy={busy === 'save'} busyLabel="Saving…" disabled={!dirty || !name.trim() || busy !== null}>Save changes</BusyButton>
        <BusyButton variant="secondary" busy={busy === 'archive'} busyLabel={item.archived ? 'Restoring…' : 'Archiving…'} disabled={busy !== null}
          onClick={() => run('archive', () => save({ archived: !item.archived }), item.archived ? 'Restored.' : 'Archived.')}>{item.archived ? 'Unarchive' : 'Archive'}</BusyButton>
        {remove && !confirm && <button type="button" className={secondary} disabled={busy !== null} onClick={() => setConfirm(true)}>Delete…</button>}
      </div>
      {remove && confirm && (
        <div role="alertdialog" aria-label="Confirm delete" className="grid gap-2 rounded-md border border-red-300 p-3 dark:border-red-800">
          <p className="text-sm">Delete “{item.name}” for good? Its member list goes too. If a send uses it, it will not be deleted: archive it instead.</p>
          <div className="flex flex-wrap gap-2">
            <BusyButton variant="secondary" busy={busy === 'delete'} busyLabel="Deleting…" disabled={busy !== null} onClick={() => run('delete', remove, 'Group deleted.')}>Yes, delete it</BusyButton>
            <button type="button" className={secondary} disabled={busy !== null} onClick={() => setConfirm(false)}>Keep it</button>
          </div>
        </div>
      )}
      {done && <p role="status" className="text-sm font-medium text-green-800 dark:text-green-300">Saved.</p>}
      {err && <Alert>{err}</Alert>}
    </form>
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
      {group.archived ? <p className={`text-sm ${muted}`}>This group is archived. Unarchive it to add people.</p>
        : <PersonPicker label="Add a person to this group" onPick={(p) => { void add(p.id); }} exclude={rows.map((r) => r.person_id)} />}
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
  const groups = useLoad(() => api.groups(true), [api]);
  const segments = useLoad(() => api.segments(true), [api]);
  const seasons = useLoad(() => api.seasons(), [api]);
  const teams = useLoad(() => api.teams({ status: null }), [api]);
  const [archParam, setArch] = useQueryParam('archived');
  const showArchived = archParam === '1';
  const [editId, setEditId] = useState<string | null>(null);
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
  const all = view === 'groups' ? gl : sl;
  const rows = all.filter((x) => showArchived || !x.archived || x.id === openId);
  const archivedCount = all.filter((x) => x.archived).length;
  const nameOf = (list: { id: string; name: string }[], id?: string) => list.find((x) => x.id === id)?.name;
  return (
    <PeoplePage title="Groups and segments" linkParams={{ view: view === 'groups' ? null : view, open: openId, archived: showArchived ? '1' : null }} actions={<a href="/people/" className={`${secondary} inline-flex items-center`}>All people</a>}>
      <p className={muted}>A group is a list you keep by hand. A segment is a rule, like "everyone on U12 teams this season", that fills itself. Nothing here sends mail.</p>
      <div role="tablist" aria-label="Groups or segments" className="flex gap-1 border-b border-neutral-300 dark:border-neutral-700">
        {(['groups', 'segments'] as const).map((v) => (
          <button key={v} type="button" role="tab" aria-selected={view === v} onClick={() => { setView(v === 'groups' ? null : v); setOpen(null); setPreview(null); }}
            className={`min-h-11 px-4 text-sm font-medium ${view === v ? 'border-b-2 border-brand text-brand dark:text-sky-400' : muted}`}>{v === 'groups' ? 'Groups' : 'Segments'}</button>
        ))}
      </div>
      <LoadState busy={cur.busy} error={cur.error} onRetry={cur.reload} message={`Loading ${view}`} />
      {openId && !cur.busy && !cur.error && !open && <NotFoundPanel what={view === 'groups' ? 'group' : 'segment'} id={openId} backHref={`/people/groups/${view === 'segments' ? '?view=segments' : ''}`} backLabel={`Back to ${view}`} />}
      {!cur.busy && !cur.error && (archivedCount > 0 || showArchived) && (
        <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" className="h-5 w-5" checked={showArchived} onChange={(e) => setArch(e.target.checked ? '1' : null)} />Show archived ({archivedCount})</label>
      )}
      {!cur.busy && !cur.error && (rows.length === 0 ? <p className={`${card} ${muted}`}>No {view} yet. Add one below.</p> : (
        <ul className="grid gap-2">
          {rows.map((x) => (
            <li key={x.id} className="grid gap-2 rounded-lg border border-neutral-300 p-3 dark:border-neutral-700">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 flex-wrap items-center gap-2"><span className="text-lg font-medium">{x.name}</span><Badge tone="plain">{DELIVER_LABEL[x.deliver_to]}</Badge>{x.archived && <Badge tone="warn">Archived</Badge>}{'member_count' in x && x.member_count !== undefined && <span className={`text-sm ${muted}`}>{x.member_count} people</span>}</div>
                <div className="flex flex-wrap items-center gap-2">
                  <IdChip id={x.id} label={view === 'groups' ? 'Group ID' : 'Segment ID'} />
                  {view === 'groups' && <button type="button" className={secondary} aria-expanded={openId === x.id} onClick={() => setOpen(openId === x.id ? null : x.id, 'push')}>{openId === x.id ? 'Hide members' : 'Members'}</button>}
                  <button type="button" className={secondary} aria-expanded={editId === x.id} onClick={() => setEditId(editId === x.id ? null : x.id)}>{editId === x.id ? 'Close edit' : 'Edit'}</button>
                  <BusyButton variant="secondary" busy={busy === `p-${x.id}`} busyLabel="Counting…" onClick={() => count(x)}>Count who gets mail</BusyButton>
                </div>
              </div>
              {'rule' in x && <p className={`text-sm ${muted}`}>{ruleText(x.rule, { team: nameOf(teams.data?.data ?? [], x.rule.team_id), season: nameOf(seasons.data?.data ?? [], x.rule.season_id), group: nameOf(gl, x.rule.group_id) })}</p>}
              {editId === x.id && (
                <ItemEditor item={x} kind={view === 'groups' ? 'group' : 'segment'} onChanged={cur.reload}
                  save={(b) => (view === 'groups' ? api.updateGroup(x.id, b) : api.updateSegment(x.id, b))}
                  remove={view === 'groups' ? async () => { await api.deleteGroup(x.id); setEditId(null); if (openId === x.id) setOpen(null); } : undefined} />
              )}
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
