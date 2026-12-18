// Admin screen API: who holds which role of the portal, read from and changed in Microsoft Entra.
//   GET    /roles/status               -> { connected, write_enabled, missing, mode }
//   GET    /roles/assignments          -> { data: Assignment[] }   (a group shows as one row; its members are not listed)
//   GET    /roles/users?q=ada          -> { data: FoundUser[] }    (person picker, 2 to 64 characters)
//   PUT    /roles/assignments          { principal_id, role, from?, confirm_guest_admin? }  give a person exactly this role (add or change). from = the role the page showed; a mismatch answers 409 CHANGED. A guest as admin needs confirm_guest_admin: true, else 409 GUEST_ADMIN_CONFIRM.
//   DELETE /roles/assignments/:id?role=<seen role>                 take a person's role away (role is optional, same check)
//   GET    /roles/audit                -> { data: AuditRow[] }     the last 50 changes
// Every route needs the admin role. The guards for changes live here, on the server, not in the screen:
// only our three roles, people only (not groups), an admin cannot take their own admin role, the last admin stays,
// every change is written to role_audit BEFORE Entra is called, and one admin may ask for 10 changes a minute.
import { Router } from 'express';
import { requireAuth } from '@frys/auth-middleware';
import { db as realDb } from '../db/client.js';
import { createGraph, GraphError, isGuid, ROLE_VALUES, type Assignment, type Graph, type RoleValue } from '../graph.js';

export const WRITES_PER_MINUTE = 10;
const CHANGED_TEXT = 'This role changed since you opened the page. Reload and try again.';

type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> };

const authConfig = () => ({ tenantId: process.env.ENTRA_TENANT_ID!, clientId: process.env.ENTRA_CLIENT_ID! });
const isRole = (v: unknown): v is RoleValue => typeof v === 'string' && (ROLE_VALUES as readonly string[]).includes(v);
const fail = (res: any, status: number, code: string, message: string) => res.status(status).json({ code, message });

/** Who may not lose admin. Pure, so it is tested without Entra. Returns an error message or null. */
export function adminGuard(opts: {
  all: Assignment[];
  target: Assignment[];
  newRole: RoleValue | null;
  actorOid: string;
}): { code: string; message: string } | null {
  const { all, target, newRole, actorOid } = opts;
  const losing = target.some((a) => a.role === 'admin') && newRole !== 'admin';
  if (!losing) return null;
  if (target[0]?.principal_id.toLowerCase() === actorOid.toLowerCase()) {
    return { code: 'SELF_ADMIN', message: 'You cannot remove your own admin role. Ask another admin to do it.' };
  }
  const targetIds = new Set(target.map((a) => a.id));
  const otherAdmins = all.filter((a) => a.role === 'admin' && !targetIds.has(a.id));
  if (otherAdmins.length === 0) return { code: 'LAST_ADMIN', message: 'This is the last admin. Make someone else an admin first.' };
  return null;
}

export function createRolesRouter(graph: Graph = createGraph(), db: Db = realDb): Router {
  const router = Router();
  router.use(requireAuth(authConfig(), 'admin'));

  const handle = (fn: (req: any, res: any) => Promise<unknown>) => async (req: any, res: any) => {
    try {
      await fn(req, res);
    } catch (e) {
      if (e instanceof GraphError) return fail(res, e.status, e.code, e.message);
      console.error('roles route failed', (e as Error)?.name); // name only
      fail(res, 500, 'INTERNAL', 'Something went wrong. Nothing was changed.');
    }
  };

  const connected = (res: any) => {
    const c = graph.config();
    if (!c.connected) {
      fail(res, 409, 'NOT_CONNECTED', 'Microsoft Graph is not connected yet.');
      return null;
    }
    return c;
  };

  router.get('/status', (_req, res) => {
    const c = graph.config();
    res.json({ connected: c.connected, write_enabled: c.writeEnabled, missing: c.missing, mode: c.mode });
  });

  router.get('/assignments', handle(async (_req, res) => {
    if (!connected(res)) return;
    res.json({ data: await graph.listAssignments() });
  }));

  router.get('/users', handle(async (req, res) => {
    if (!connected(res)) return;
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    // Letters, digits, space and . _ @ - + only: the text goes into a Graph filter.
    if (q.length < 2 || q.length > 64 || !/^[\p{L}\p{N} ._@+'-]+$/u.test(q)) {
      return fail(res, 400, 'BAD_REQUEST', 'Type 2 to 64 letters or numbers of a name or email.');
    }
    res.json({ data: await graph.searchUsers(q) });
  }));

  router.get('/audit', handle(async (_req, res) => {
    const { rows } = await db.query(
      `SELECT id, actor_name, action, target_id, target_name, target_upn, role, previous_role, outcome, detail, created_at
       FROM role_audit WHERE outcome <> 'requested' ORDER BY created_at DESC LIMIT 50`
    );
    res.json({ data: rows });
  }));

  type Change = { action: 'set' | 'remove'; target: Assignment[]; role: RoleValue | null };

  /** Shared by PUT and DELETE: guards, rate limit, audit, then Entra. */
  async function apply(req: any, res: any, change: Change, who: { id: string; name: string; upn: string | null }, run: () => Promise<void>) {
    const actor = req.user as { oid: string; name?: string };
    const previous = change.target.map((a) => a.role).filter(Boolean).join(',') || null;
    const { rows } = await db.query(
      `SELECT COUNT(*) AS n FROM role_audit WHERE actor_oid = $1 AND outcome = 'requested' AND created_at > NOW() - INTERVAL '1 minute'`,
      [actor.oid]
    );
    if (Number(rows[0]?.n ?? 0) >= WRITES_PER_MINUTE) {
      res.setHeader('Retry-After', '60');
      return fail(res, 429, 'RATE_LIMITED', 'Too many role changes in a minute. Wait a minute and try again.');
    }
    const row = (outcome: string, detail: string | null) =>
      db.query(
        `INSERT INTO role_audit (actor_oid, actor_name, action, target_id, target_name, target_upn, role, previous_role, outcome, detail)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [actor.oid, (actor.name ?? '').slice(0, 120) || null, change.action, who.id, who.name.slice(0, 120), who.upn, change.role, previous, outcome, detail]
      );
    // If this row cannot be written, nothing is changed in Entra.
    await row('requested', null);
    try {
      await run();
    } catch (e) {
      await row('failed', e instanceof GraphError ? e.code : 'INTERNAL').catch(() => {});
      throw e;
    }
    await row('done', null).catch((e) => console.error('audit done row failed', (e as Error)?.name));
  }

  router.put('/assignments', handle(async (req, res) => {
    const c = connected(res);
    if (!c) return;
    if (!c.writeEnabled) return fail(res, 409, 'WRITE_OFF', 'Changing roles is switched off. Ask the owner to turn it on.');
    const { principal_id: pid, role, from, confirm_guest_admin: okGuestAdmin } = req.body ?? {};
    // Optional: the role the admin saw when the page loaded (null = none). If it moved since, ask them to reload.
    if (from !== undefined && from !== null && !isRole(from)) return fail(res, 400, 'BAD_REQUEST', 'from must be a role or null.');
    if (!isGuid(pid) || !isRole(role)) return fail(res, 400, 'BAD_REQUEST', 'Send principal_id (a person id) and role (admin, marketing_manager or volunteer).');
    const all = await graph.listAssignments(true);
    const mine = all.filter((a) => a.principal_id.toLowerCase() === pid.toLowerCase());
    if (mine.some((a) => a.principal_type !== 'User')) return fail(res, 409, 'NOT_A_PERSON', 'Groups are managed in Microsoft Entra, not here.');
    const keep = mine.filter((a) => a.role === role);
    const drop = mine.filter((a) => a.role !== role);
    // Already exactly this role: nothing to do, nothing to record.
    if (keep.length === 1 && drop.length === 0) return res.json({ changed: false, data: keep[0] });
    if (from !== undefined && !(from === null ? mine.every((a) => a.role === null) : mine.some((a) => a.role === from))) return fail(res, 409, 'CHANGED', CHANGED_TEXT);
    const stop = adminGuard({ all, target: mine, newRole: role, actorOid: req.user.oid });
    if (stop) return fail(res, 409, stop.code, stop.message);
    // Name the person from Entra itself, never from what the browser sent.
    const known = mine[0];
    const found = known ? { id: known.principal_id, name: known.name, upn: known.upn, guest: !!known.guest } : await graph.getUser(pid);
    // An outside person (contractor) as admin needs a second, explicit yes. The screen asks; the server insists.
    if (role === 'admin' && found.guest && okGuestAdmin !== true) {
      return fail(res, 409, 'GUEST_ADMIN_CONFIRM', 'This person is a guest. Confirm to make a guest an admin.');
    }
    let madeId = keep[0]?.id ?? '';
    await apply(req, res, { action: 'set', target: mine, role }, found, async () => {
      // Add the new role first, then remove the old ones, so the person is never left with nothing.
      if (!keep.length) madeId = await graph.createAssignment(pid, role);
      for (const a of drop) await graph.deleteAssignment(a.id);
    });
    if (res.headersSent) return;
    res.json({ changed: true, data: { ...(keep[0] ?? { principal_id: pid, principal_type: 'User', name: found.name, upn: found.upn, created_at: new Date().toISOString() }), id: madeId, role } });
  }));

  router.delete('/assignments/:id', handle(async (req, res) => {
    const c = connected(res);
    if (!c) return;
    if (!c.writeEnabled) return fail(res, 409, 'WRITE_OFF', 'Changing roles is switched off. Ask the owner to turn it on.');
    const id = String(req.params.id);
    if (!/^[A-Za-z0-9_-]{10,80}$/.test(id)) return fail(res, 400, 'BAD_REQUEST', 'Bad assignment id.');
    const all = await graph.listAssignments(true);
    const one = all.find((a) => a.id === id);
    // Already gone: removing twice is fine.
    if (!one) return res.json({ changed: false });
    if (one.principal_type !== 'User') return fail(res, 409, 'NOT_A_PERSON', 'Groups are managed in Microsoft Entra, not here.');
    if (!one.role) return fail(res, 409, 'NOT_OURS', 'This is not one of the three portal roles. Change it in Microsoft Entra.');
    const seen = req.query.role;
    if (seen !== undefined && seen !== one.role) return fail(res, 409, 'CHANGED', CHANGED_TEXT);
    const stop = adminGuard({ all, target: [one], newRole: null, actorOid: req.user.oid });
    if (stop) return fail(res, 409, stop.code, stop.message);
    await apply(req, res, { action: 'remove', target: [one], role: null }, { id: one.principal_id, name: one.name, upn: one.upn }, () => graph.deleteAssignment(one.id));
    if (res.headersSent) return;
    res.json({ changed: true });
  }));

  return router;
}
