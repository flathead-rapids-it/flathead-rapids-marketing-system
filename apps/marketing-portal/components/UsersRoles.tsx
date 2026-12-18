'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { rolesOf } from '@frys/web-auth';
import { useAuth } from './AuthProvider';
import { useApi } from './Shell';
import Wait from './Wait';
import IdChip from './IdChip';
import { useQueryParam } from './useQueryParam';
import { Alert, input, msg, primary, secondary } from './ui';
import { pushToast } from '../lib/toast';
import { ApiError } from '../lib/api';
import type { FoundUser, RoleAssignment, RoleAuditRow, RoleName, RolesStatus } from '../lib/api';
import {
  NOT_CONNECTED_TEXT, ROLE_CHIP, ROLE_LABEL, ROLE_MEANS, ROLE_ORDER, SETUP_STEPS, SIGNIN_NOTE,
  SETUP_DOC_URL, WRITE_OFF_TEXT, guestAdminText, applyRemove, applySet, canManage, chipText, confirmText, filterAssignments, isRoleFilter, roleText, sortAssignments, viaText,
} from '../lib/roles';

const when = (iso: string) => new Date(iso).toLocaleString();
const muted = 'text-neutral-600 dark:text-neutral-400';
const link = 'min-h-11 rounded-md px-2 text-sm font-medium underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-brand';

function RoleSelect({ value, onChange, label, disabled }: { value: RoleName; onChange: (r: RoleName) => void; label: string; disabled?: boolean }) {
  return (
    <select aria-label={label} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value as RoleName)} className={`${input} w-full sm:w-auto`}>
      {ROLE_ORDER.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
    </select>
  );
}

function Chip({ role }: { role: RoleName | null }) {
  return <span className={`inline-block whitespace-nowrap rounded-full px-2.5 py-0.5 text-sm font-medium ${ROLE_CHIP[role ?? 'none']}`}>{chipText(role)}</span>;
}

function Confirm({ boxRef, label, text, extra, yes = 'Yes, go ahead', onYes, onNo }: { boxRef: React.Ref<HTMLDivElement>; label: string; text: string; extra?: string; yes?: string; onYes: () => void; onNo: () => void }) {
  return (
    <div ref={boxRef} role="alertdialog" aria-label={label} className="grid gap-3 rounded-md bg-red-50 p-3 text-red-900 dark:bg-red-950 dark:text-red-100">
      <p className="font-semibold">{text}</p>
      {extra && <p className="text-sm">{extra}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={onYes} className="min-h-11 rounded-lg bg-red-700 px-4 font-semibold text-white">{yes}</button>
        <button type="button" onClick={onNo} className={secondary}>Cancel</button>
      </div>
    </div>
  );
}

/** Admin settings: who holds which portal role, read from Microsoft Entra, with admin-only changes. */
export default function UsersRoles() {
  const api = useApi();
  const { account } = useAuth();
  const admin = rolesOf(account).includes('admin');
  const me = (account as { localAccountId?: string } | null)?.localAccountId?.toLowerCase();

  // Filter, role filter and the open row live in the address, so the view can be shared and reloaded.
  const [qParam, setQParam] = useQueryParam('q');
  const [roleParam, setRoleParam] = useQueryParam('role');
  const [openParam, setOpenParam] = useQueryParam('person');
  const text = qParam ?? '';
  const roleFilter = isRoleFilter(roleParam) ? roleParam : 'all';

  const [status, setStatus] = useState<RolesStatus | null>(null);
  const [rows, setRows] = useState<RoleAssignment[]>([]);
  const [audit, setAudit] = useState<RoleAuditRow[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<Set<string>>(new Set());
  const [ask, setAsk] = useState<{ kind: 'set' | 'remove'; row: RoleAssignment; role: RoleName | null } | null>(null);
  const [draft, setDraft] = useState<Record<string, RoleName>>({});
  const [info, setInfo] = useState(false);
  // Microsoft refused a change: the owner has not granted the write permission yet.
  const [denied, setDenied] = useState(false);
  const [adding, setAdding] = useState(false);
  const [pq, setPq] = useState('');
  const [found, setFound] = useState<FoundUser[] | null>(null);
  const [pick, setPick] = useState<FoundUser | null>(null);
  const [newRole, setNewRole] = useState<RoleName>('marketing_manager');
  const [confirmAdd, setConfirmAdd] = useState(false);
  const confirmBox = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    setError(null);
    setBusy(true);
    try {
      const s = await api.rolesStatus();
      setStatus(s);
      if (s.connected) {
        const [a, l] = await Promise.all([api.roleAssignments(), api.roleAudit().catch(() => ({ data: [] as RoleAuditRow[] }))]);
        setRows(a.data);
        setAudit(l.data);
      }
    } catch (e) {
      setError(msg(e, 'Could not load users and roles.'));
    } finally {
      setBusy(false);
    }
  }, [api]);

  useEffect(() => {
    if (admin) void load();
  }, [admin, load]);

  // A confirm box opens below the row. Bring it into view (rule: a click that changes a section elsewhere scrolls to it).
  useEffect(() => {
    if (ask || confirmAdd) confirmBox.current?.scrollIntoView?.({ block: 'nearest' });
  }, [ask, confirmAdd]);

  useEffect(() => {
    const t = pq.trim();
    setPick(null);
    if (t.length < 2) { setFound(null); return; }
    const timer = setTimeout(() => {
      api.findPeople(t).then((r) => setFound(r.data)).catch((e) => { setFound([]); setError(msg(e, 'Could not search people.')); });
    }, 300);
    return () => clearTimeout(timer);
  }, [pq, api]);

  const refreshAudit = () => api.roleAudit().then((l) => setAudit(l.data)).catch(() => {});

  /**
   * Changes wait 8 seconds with Undo (the same pattern as Moderation). Nothing is sent until the hold ends.
   * While held, the row's buttons are off.
   */
  const hold = (key: string, label: string, run: () => Promise<void>) => {
    setPending((p) => new Set(p).add(key));
    const done = () => setPending((p) => { const n = new Set(p); n.delete(key); return n; });
    pushToast({
      text: label,
      undo: { onUndo: done },
      onExpire: async () => {
        try {
          await run();
          pushToast({ text: 'Done. It shows after they sign out and in.' });
        } catch (e) {
          pushToast({ text: msg(e, 'The change failed. Nothing was changed.') });
          if (e instanceof ApiError && e.code === 'WRITE_NOT_GRANTED') setDenied(true);
          if (e instanceof ApiError && e.code === 'CHANGED') void load();
        } finally {
          done();
          void refreshAudit();
        }
      },
    });
  };

  const confirmed = () => {
    if (!ask) return;
    const { kind, row, role } = ask;
    setAsk(null);
    setOpenParam(null);
    if (kind === 'remove') {
      hold(row.id, `Taking away ${row.name}'s role.`, async () => { await api.removeRole(row.id, row.role); setRows((r) => applyRemove(r, row.id)); });
    } else if (role) {
      hold(row.id, `Making ${row.name} ${ROLE_LABEL[role]}.`, async () => {
        const res = await api.setRole(row.principal_id, role, row.role, !!row.guest);
        setRows((r) => applySet(r, res.data));
      });
    }
  };

  const confirmedAdd = () => {
    if (!pick) return;
    const person = pick;
    const role = newRole;
    const current = rows.find((r) => r.principal_type === 'User' && r.principal_id.toLowerCase() === person.id.toLowerCase())?.role;
    setConfirmAdd(false);
    setAdding(false);
    setPq('');
    setFound(null);
    hold(person.id, `Giving ${person.name} ${ROLE_LABEL[role]}.`, async () => {
      const res = await api.setRole(person.id, role, current ?? null, !!person.guest);
      setRows((r) => applySet(r, { ...res.data, name: res.data.name || person.name, upn: res.data.upn ?? person.upn }));
    });
  };

  if (!admin) return null;
  const canWrite = !!status?.write_enabled;
  const connected = !!status?.connected;
  const sorted = filterAssignments(sortAssignments(rows), text, roleFilter);
  const filtering = text.trim() !== '' || roleFilter !== 'all';

  return (
    <div className="grid w-full min-w-0 gap-4 p-4 pt-0 [overflow-wrap:anywhere]">
      <section aria-labelledby="ur-title" className="grid gap-4 rounded-lg border border-neutral-300 p-4 dark:border-neutral-700">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h2 id="ur-title" className="text-lg font-semibold">Users and roles</h2>
            {connected && !canWrite && <span className={`rounded-full border border-neutral-300 px-2 text-xs dark:border-neutral-700 ${muted}`}>Read only</span>}
            <button
              type="button" aria-expanded={info} aria-controls="ur-info" aria-label="About roles" onClick={() => setInfo((o) => !o)}
              className="relative inline-grid size-6 shrink-0 place-items-center rounded-full border border-neutral-400 text-xs font-semibold before:absolute before:-inset-3 before:content-[''] dark:border-neutral-500"
            ><span aria-hidden>i</span></button>
          </div>
          {canWrite && !adding && <button type="button" onClick={() => setAdding(true)} className={`${primary} w-full sm:w-auto`}>Add person</button>}
        </div>

        {info && (
          <div id="ur-info" className="grid gap-2 rounded-md bg-neutral-100 p-3 text-sm dark:bg-neutral-900">
            <dl className="grid gap-1">
              {ROLE_ORDER.map((r) => <div key={r}><dt className="inline font-medium">{ROLE_LABEL[r]}: </dt><dd className="inline">{ROLE_MEANS[r]}</dd></div>)}
            </dl>
            <p>{SIGNIN_NOTE}</p>
            <p className={muted}>Full guide: docs/users-and-roles.md</p>
          </div>
        )}

        <Wait active={busy} message="Reading Microsoft Entra" usually="Usually 1-4 s." scroll={false} />
        {error && (
          <div className="flex flex-wrap items-center gap-3">
            <Alert>{error}</Alert>
            <button type="button" onClick={() => void load()} className={secondary}>Try again</button>
          </div>
        )}

        {connected && (!canWrite || denied) && (
          <p className="text-sm">{WRITE_OFF_TEXT} <a href={SETUP_DOC_URL} target="_blank" rel="noreferrer" className={link}>How to turn it on</a></p>
        )}

        {status && !connected && (
          <div className="grid gap-2 text-sm">
            <p>{NOT_CONNECTED_TEXT}</p>
            <details className="rounded-md bg-neutral-100 p-3 dark:bg-neutral-900">
              <summary className="min-h-6 cursor-pointer font-medium">Setup steps (owner)</summary>
              <ol className="mt-2 list-decimal pl-5">{SETUP_STEPS.map((s) => <li key={s}>{s}</li>)}</ol>
              {status.missing.length > 0 && <p className={`mt-2 ${muted}`}>Missing: {status.missing.join(', ')}</p>}
            </details>
          </div>
        )}

        {adding && canWrite && (
          <div className="grid gap-3 rounded-md border border-neutral-200 p-3 dark:border-neutral-800">
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-semibold">Add person</h3>
              <button type="button" onClick={() => { setAdding(false); setPq(''); setFound(null); setConfirmAdd(false); }} className={link}>Close</button>
            </div>
            <input aria-label="Search people by name or email" placeholder="Name or email" value={pq} onChange={(e) => setPq(e.target.value)} autoComplete="off" maxLength={64} className={`${input} w-full`} />
            {found && found.length === 0 && pq.trim().length >= 2 && <p className={`text-sm ${muted}`}>Nobody found.</p>}
            {found && found.length > 0 && !pick && (
              <ul className="grid gap-1" aria-label="People found">
                {found.map((u) => (
                  <li key={u.id}><button type="button" onClick={() => setPick(u)} className={`${secondary} w-full text-left`}>{u.name} <span className={`text-sm ${muted}`}>{u.upn}{u.guest ? ' (guest)' : ''}</span></button></li>
                ))}
              </ul>
            )}
            {pick && (
              <div className="grid gap-2">
                <p className="text-sm"><strong>{pick.name}</strong> <span className={muted}>{pick.upn}</span></p>
                <RoleSelect value={newRole} label="Role to give" onChange={setNewRole} />
                {!confirmAdd ? (
                  <button type="button" onClick={() => setConfirmAdd(true)} className={`${primary} w-full sm:w-auto`}>Give role</button>
                ) : (
                  <Confirm boxRef={confirmBox} label="Confirm new role" text={confirmText('set', pick.name, newRole)} extra={newRole === 'admin' && pick.guest ? guestAdminText(pick.name) : undefined} yes={newRole === 'admin' && pick.guest ? 'Yes, make a guest admin' : undefined} onYes={confirmedAdd} onNo={() => setConfirmAdd(false)} />
                )}
              </div>
            )}
          </div>
        )}

        {connected && (
          <>
            <div className="flex flex-wrap gap-2">
              <input
                type="search" aria-label="Filter by name or email" placeholder="Filter by name or email" value={text} maxLength={64}
                onChange={(e) => setQParam(e.target.value || null)} className={`${input} min-w-0 flex-1 basis-48`}
              />
              <select aria-label="Filter by role" value={roleFilter} onChange={(e) => setRoleParam(e.target.value === 'all' ? null : e.target.value)} className={`${input} w-full sm:w-auto`}>
                <option value="all">All roles</option>
                {ROLE_ORDER.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
                <option value="guest">Guests</option>
                <option value="none">No role</option>
              </select>
            </div>

            {sorted.length === 0 && !busy ? (
              <p className={`text-sm ${muted}`}>
                {filtering ? 'No match. ' : 'Nobody has a role yet.'}
                {filtering && <button type="button" onClick={() => { setQParam(null); setRoleParam(null); }} className={link}>Clear filter</button>}
              </p>
            ) : (
              <ul aria-label="People and groups with a role" className="divide-y divide-neutral-200 dark:divide-neutral-800">
                {sorted.map((a) => {
                  const isMe = !!me && a.principal_id.toLowerCase() === me;
                  const isGroup = a.principal_type === 'Group';
                  const held = pending.has(a.id) || pending.has(a.principal_id);
                  const manage = canWrite && canManage(a);
                  const sel = draft[a.id] ?? a.role ?? 'volunteer';
                  const open = openParam === a.id;
                  const panel = `ur-row-${a.id}`;
                  return (
                    <li key={a.id} className="grid gap-3 py-3">
                      <div className="grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-1 sm:grid-cols-[1fr_11rem_auto]">
                        <div className="min-w-0">
                          <p className="font-medium">
                            {a.name || 'Unnamed'}
                            {isMe && <span className="ml-2 rounded bg-neutral-200 px-1.5 text-xs font-normal dark:bg-neutral-800">You</span>}
                            {a.guest && <span className="ml-2 rounded border border-neutral-300 px-1.5 text-xs font-normal dark:border-neutral-700">Guest</span>}
                            {isGroup && <span className="ml-2 rounded border border-neutral-300 px-1.5 text-xs font-normal dark:border-neutral-700">Group</span>}
                          </p>
                          {a.upn && <p className={`text-sm ${muted}`}>{a.upn}</p>}
                        </div>
                        <div className="col-start-1 sm:col-start-auto"><Chip role={a.role} /></div>
                        <button
                          type="button" aria-expanded={open} aria-controls={panel} aria-label={`${manage ? 'Manage' : 'Details for'} ${a.name}`}
                          onClick={() => { setAsk(null); setOpenParam(open ? null : a.id); }}
                          className={`${secondary} min-w-28 col-start-2 row-span-2 row-start-1 sm:col-start-auto sm:row-span-1 sm:row-start-auto`}
                        >{open ? 'Close' : manage ? 'Manage' : 'Details'}</button>
                      </div>
                      {held && <p className="text-sm font-medium" aria-live="polite">Change waiting. Use Undo in the message to stop it.</p>}
                      {open && (
                        <div id={panel} className="grid gap-3 rounded-md bg-neutral-50 p-3 dark:bg-neutral-900">
                          <div className="flex flex-wrap items-center gap-x-3 text-sm">
                            <span>{viaText(a)}</span>
                            <IdChip id={a.principal_id} label={isGroup ? 'Group ID' : 'Person ID'} showLabel />
                          </div>
                          {manage && !ask && (
                            <div className="flex flex-wrap items-center gap-2">
                              <RoleSelect value={sel} label={`New role for ${a.name}`} disabled={held} onChange={(r) => setDraft((d) => ({ ...d, [a.id]: r }))} />
                              <button type="button" disabled={held || sel === a.role} onClick={() => setAsk({ kind: 'set', row: a, role: sel })} className={`${primary} w-full sm:w-auto`}>Save</button>
                              <button type="button" disabled={held} onClick={() => setAsk({ kind: 'remove', row: a, role: null })} className={`${link} text-red-700 dark:text-red-300`}>Remove role</button>
                            </div>
                          )}
                          {ask?.row.id === a.id && (
                            <Confirm
                              boxRef={confirmBox} label="Confirm role change" text={confirmText(ask.kind, a.name, ask.role)}
                              extra={isMe && ask.role !== 'admin' ? 'The server will refuse this: you cannot remove your own admin role.' : ask.role === 'admin' && a.guest ? guestAdminText(a.name) : undefined}
                              yes={ask.role === 'admin' && a.guest ? 'Yes, make a guest admin' : undefined}
                              onYes={confirmed} onNo={() => setAsk(null)}
                            />
                          )}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}

            {audit.length > 0 && (
              <details className="text-sm">
                <summary className="min-h-6 cursor-pointer font-medium">Recent changes ({audit.length})</summary>
                <ul className="mt-2 grid gap-1">
                  {audit.map((r) => (
                    <li key={r.id} className={muted}>
                      {when(r.created_at)}: {r.actor_name ?? 'An admin'} {r.action === 'remove' ? 'removed the role of' : `set ${roleText(r.role)} for`} {r.target_name ?? r.target_id}
                      {r.outcome === 'failed' ? ' (failed, nothing changed)' : ''}.
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </>
        )}
      </section>
    </div>
  );
}
