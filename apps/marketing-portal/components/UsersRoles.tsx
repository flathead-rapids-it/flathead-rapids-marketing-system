'use client';

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { rolesOf } from '@frys/web-auth';
import { useAuth } from './AuthProvider';
import { useApi } from './Shell';
import Wait from './Wait';
import IdChip from './IdChip';
import { Alert, input, msg, primary, secondary } from './ui';
import { pushToast } from '../lib/toast';
import type { FoundUser, RoleAssignment, RoleAuditRow, RoleName, RolesStatus } from '../lib/api';
import {
  NOT_CONNECTED_TEXT, ROLE_LABEL, ROLE_MEANS, ROLE_ORDER, SETUP_STEPS, SIGNIN_NOTE, TERMS,
  applyRemove, applySet, canManage, confirmText, roleText, sortAssignments, viaText,
} from '../lib/roles';

/** A small "i" that opens a short explanation under the term. Works by tap, click and keyboard. */
function Term({ id }: { id: keyof typeof TERMS }) {
  const [open, setOpen] = useState(false);
  const box = useId();
  const t = TERMS[id];
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      {t.label}
      <button
        type="button" aria-expanded={open} aria-controls={box} aria-label={`About ${t.label}`} onClick={() => setOpen((o) => !o)}
        className="relative inline-grid size-5 shrink-0 place-items-center rounded-full border border-neutral-400 text-xs font-semibold leading-none text-neutral-700 before:absolute before:-inset-3 before:content-[''] dark:border-neutral-500 dark:text-neutral-300"
      >
        <span aria-hidden>i</span>
      </button>
      {open && <span id={box} role="note" className="basis-full rounded-md bg-neutral-100 p-2 text-sm font-normal text-neutral-800 dark:bg-neutral-900 dark:text-neutral-200">{t.means}</span>}
    </span>
  );
}

const when = (iso: string) => new Date(iso).toLocaleString();

function RoleSelect({ value, onChange, label, disabled }: { value: RoleName; onChange: (r: RoleName) => void; label: string; disabled?: boolean }) {
  return (
    <select aria-label={label} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value as RoleName)} className={`${input} w-full sm:w-auto`}>
      {ROLE_ORDER.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
    </select>
  );
}

/** Admin settings: who holds which portal role, read from Microsoft Entra, with admin-only changes. */
export default function UsersRoles() {
  const api = useApi();
  const { account } = useAuth();
  const admin = rolesOf(account).includes('admin');
  const me = (account as { localAccountId?: string } | null)?.localAccountId?.toLowerCase();

  const [status, setStatus] = useState<RolesStatus | null>(null);
  const [rows, setRows] = useState<RoleAssignment[]>([]);
  const [audit, setAudit] = useState<RoleAuditRow[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<Set<string>>(new Set());
  const [ask, setAsk] = useState<{ kind: 'set' | 'remove'; row: RoleAssignment; role: RoleName | null } | null>(null);
  const [draft, setDraft] = useState<Record<string, RoleName>>({});
  const [q, setQ] = useState('');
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
    const text = q.trim();
    setPick(null);
    if (text.length < 2) { setFound(null); return; }
    const t = setTimeout(() => {
      api.findPeople(text).then((r) => setFound(r.data)).catch((e) => { setFound([]); setError(msg(e, 'Could not search people.')); });
    }, 300);
    return () => clearTimeout(t);
  }, [q, api]);

  const refreshAudit = () => api.roleAudit().then((l) => setAudit(l.data)).catch(() => {});

  /**
   * Changes wait 8 seconds with Undo (the same pattern as Moderation). Nothing is sent until the hold ends.
   * While held, the row's buttons are off.
   */
  const hold = (key: string, text: string, run: () => Promise<void>) => {
    setPending((p) => new Set(p).add(key));
    const done = () => setPending((p) => { const n = new Set(p); n.delete(key); return n; });
    pushToast({
      text,
      undo: { onUndo: done },
      onExpire: async () => {
        try {
          await run();
          pushToast({ text: 'Done. The person sees it after they sign out and in.' });
        } catch (e) {
          pushToast({ text: msg(e, 'The change failed. Nothing was changed.') });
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
    if (kind === 'remove') {
      hold(row.id, `Taking away ${row.name}'s role.`, async () => { await api.removeRole(row.id); setRows((r) => applyRemove(r, row.id)); });
    } else if (role) {
      hold(row.id, `Making ${row.name} ${ROLE_LABEL[role]}.`, async () => {
        const res = await api.setRole(row.principal_id, role);
        setRows((r) => applySet(r, res.data));
      });
    }
  };

  const confirmedAdd = () => {
    if (!pick) return;
    const person = pick;
    const role = newRole;
    setConfirmAdd(false);
    setQ('');
    setFound(null);
    hold(person.id, `Giving ${person.name} ${ROLE_LABEL[role]}.`, async () => {
      const res = await api.setRole(person.id, role);
      setRows((r) => applySet(r, { ...res.data, name: res.data.name || person.name, upn: res.data.upn ?? person.upn }));
    });
  };

  if (!admin) return null;
  const canWrite = !!status?.write_enabled;
  const sorted = sortAssignments(rows);

  return (
    <div className="grid w-full min-w-0 gap-4 p-4 pt-0 [overflow-wrap:anywhere]">
      <section aria-labelledby="ur-title" className="grid gap-3 rounded-lg border border-neutral-300 p-4 dark:border-neutral-700">
        <h2 id="ur-title" className="text-lg font-semibold">Users and roles</h2>
        <Wait active={busy} message="Reading Microsoft Entra" usually="Usually 1-4 s." scroll={false} />
        {error && <Alert>{error}</Alert>}
        {error && <button type="button" onClick={() => void load()} className={`${secondary} w-full sm:w-auto`}>Try again</button>}

        <dl className="grid gap-2 text-sm">
          {ROLE_ORDER.map((r) => (
            <div key={r}><dt className="font-medium">{ROLE_LABEL[r]} <span className="font-normal text-neutral-600 dark:text-neutral-400">({r})</span></dt><dd className="text-neutral-700 dark:text-neutral-300">{ROLE_MEANS[r]}</dd></div>
          ))}
        </dl>
        <p className="text-sm text-neutral-700 dark:text-neutral-300"><Term id="signin" />. {SIGNIN_NOTE}</p>

        {status && !status.connected && (
          <div className="grid gap-2 rounded-md bg-amber-50 p-3 text-sm text-amber-950 dark:bg-amber-950 dark:text-amber-100">
            <p className="font-semibold">{NOT_CONNECTED_TEXT}</p>
            <p>What the owner does:</p>
            <ol className="list-decimal pl-5">{SETUP_STEPS.map((s) => <li key={s}>{s}</li>)}</ol>
            {status.missing.length > 0 && <p>Still missing: {status.missing.join(', ')}.</p>}
          </div>
        )}

        {status?.connected && (
          <>
            {!canWrite && <p className="rounded-md bg-neutral-100 p-3 text-sm dark:bg-neutral-900">Read only. Changing roles here is switched off. Change them in Microsoft Entra (Enterprise applications, FRYS Marketing, Users and groups).</p>}
            <ul className="grid gap-3" aria-label="People and groups with a role">
              {sorted.map((a) => {
                const isMe = !!me && a.principal_id.toLowerCase() === me;
                const held = pending.has(a.id) || pending.has(a.principal_id);
                const manage = canWrite && canManage(a);
                const sel = draft[a.id] ?? a.role ?? 'volunteer';
                const open = ask?.row.id === a.id;
                return (
                  <li key={a.id} className="grid gap-2 rounded-md border border-neutral-200 p-3 dark:border-neutral-800">
                    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                      <p className="font-medium">{a.name || 'Unnamed'}{isMe && <span className="ml-2 rounded bg-neutral-200 px-1.5 text-xs dark:bg-neutral-800">You</span>}</p>
                      <p className="text-sm"><Term id="role" />: <strong>{roleText(a.role)}</strong></p>
                    </div>
                    <p className="text-sm text-neutral-700 dark:text-neutral-300">{a.upn ?? (a.principal_type === 'Group' ? 'Microsoft 365 group' : 'No email shown')}</p>
                    <p className="text-sm text-neutral-700 dark:text-neutral-300">{a.principal_type === 'Group' ? <Term id="group" /> : <Term id="direct" />} · {viaText(a)}</p>
                    <IdChip id={a.principal_id} label={a.principal_type === 'Group' ? 'Group ID' : 'Person ID'} showLabel />
                    {held && <p className="text-sm font-medium" aria-live="polite">Change waiting. Use Undo in the message if you changed your mind.</p>}
                    {manage && !open && (
                      <div className="flex flex-wrap items-center gap-2">
                        <RoleSelect value={sel} label={`New role for ${a.name}`} disabled={held} onChange={(r) => setDraft((d) => ({ ...d, [a.id]: r }))} />
                        <button type="button" disabled={held || sel === a.role} onClick={() => setAsk({ kind: 'set', row: a, role: sel })} className={`${secondary} w-full sm:w-auto`}>Change role</button>
                        <button type="button" disabled={held} onClick={() => setAsk({ kind: 'remove', row: a, role: null })} className={`${secondary} w-full sm:w-auto`}>Remove role</button>
                      </div>
                    )}
                    {open && ask && (
                      <div ref={confirmBox} role="alertdialog" aria-label="Confirm role change" className="grid gap-3 rounded-md bg-red-50 p-3 text-red-900 dark:bg-red-950 dark:text-red-100">
                        <p className="font-semibold">{confirmText(ask.kind, a.name, ask.role)}</p>
                        {isMe && ask.role !== 'admin' && <p>The server will refuse this: you cannot remove your own admin role.</p>}
                        <div className="flex flex-wrap gap-2">
                          <button type="button" onClick={confirmed} className="min-h-11 rounded-lg bg-red-700 px-4 font-semibold text-white">Yes, go ahead</button>
                          <button type="button" onClick={() => setAsk(null)} className={secondary}>Cancel</button>
                        </div>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
            {rows.length === 0 && !busy && <p className="text-sm">Nobody has a role yet.</p>}

            {canWrite && (
              <div className="grid gap-2 rounded-md border border-neutral-200 p-3 dark:border-neutral-800">
                <h3 className="font-semibold">Give a person a role</h3>
                <label className="grid gap-1 text-sm">Search by name or email
                  <input value={q} onChange={(e) => setQ(e.target.value)} autoComplete="off" maxLength={64} className={`${input} w-full`} />
                </label>
                {found && found.length === 0 && q.trim().length >= 2 && <p className="text-sm">Nobody found.</p>}
                {found && found.length > 0 && !pick && (
                  <ul className="grid gap-1" aria-label="People found">
                    {found.map((u) => (
                      <li key={u.id}><button type="button" onClick={() => setPick(u)} className={`${secondary} w-full text-left`}>{u.name} <span className="text-sm text-neutral-600 dark:text-neutral-400">{u.upn}</span></button></li>
                    ))}
                  </ul>
                )}
                {pick && (
                  <div className="grid gap-2">
                    <p className="text-sm">Selected: <strong>{pick.name}</strong> {pick.upn}</p>
                    <RoleSelect value={newRole} label="Role to give" onChange={setNewRole} />
                    {!confirmAdd ? (
                      <button type="button" onClick={() => setConfirmAdd(true)} className={`${primary} w-full sm:w-auto`}>Give role</button>
                    ) : (
                      <div ref={confirmBox} role="alertdialog" aria-label="Confirm new role" className="grid gap-3 rounded-md bg-red-50 p-3 text-red-900 dark:bg-red-950 dark:text-red-100">
                        <p className="font-semibold">{confirmText('set', pick.name, newRole)}</p>
                        <div className="flex flex-wrap gap-2">
                          <button type="button" onClick={confirmedAdd} className="min-h-11 rounded-lg bg-red-700 px-4 font-semibold text-white">Yes, go ahead</button>
                          <button type="button" onClick={() => setConfirmAdd(false)} className={secondary}>Cancel</button>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            <div className="grid gap-2">
              <h3 className="font-semibold">Recent role changes</h3>
              {audit.length === 0 ? <p className="text-sm">No changes made here yet.</p> : (
                <ul className="grid gap-1 text-sm">
                  {audit.map((r) => (
                    <li key={r.id} className="rounded-md bg-neutral-100 p-2 dark:bg-neutral-900">
                      {when(r.created_at)}: {r.actor_name ?? 'An admin'} {r.action === 'remove' ? 'took away the role of' : `set ${roleText(r.role)} for`} {r.target_name ?? r.target_id}
                      {r.outcome === 'failed' ? ' (failed, nothing changed)' : ''}.
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </>
        )}
      </section>
    </div>
  );
}
