// Shared bits of the plan and admin routes (slice R1): handler wrapper, error mapping, who is calling, role checks, names.
import type express from 'express';
import { AdsError } from '@frys/ads-core';
import type { Q, QTx } from '../core/repo.js';
import type { JobQueue } from '../executor/deps.js';
import { note } from '../executor/plans.js';

/** What the routes need from outside. Unset db = the routes answer 503 (the skeleton and its tests have no database). */
export interface ApiDeps {
  db?: QTx;
  queue?: JobQueue;
  /** Calls the kill Lambda (RequestResponse) with the caller's own bearer token. Never throws the raw platform text. */
  invokeKill?: (token: string, reason: string) => Promise<any>;
  /** Asks the kill Lambda to set one flag (H3: the API's database role cannot write ad_flags). Unset = write directly (tests, local runs). */
  invokeSetFlag?: (token: string, key: string, value: string) => Promise<any>;
  /** Asks the kill Lambda to add or change an ad account (the API's database role cannot write ad_accounts). Unset = write directly (tests, local runs). */
  invokeAccount?: (token: string, action: 'account_create' | 'account_update', id: string | null, body: unknown) => Promise<any>;
  /** ADS_SECRET_NAMES: the secret names an account may point at. Used only when the API writes directly (no invoker). */
  secretNames?: Record<string, string>;
  now?: () => Date;
}

export interface Caller { id: string; name: string; email: string; roles: string[]; isAdmin: boolean; token: string }

export class HttpError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly extra: Record<string, unknown> = {}) { super(message); }
}

export const ah = (fn: (req: any, res: any) => Promise<unknown>): express.RequestHandler => (req, res, next) => { fn(req, res).catch(next); };

/** AdsError codes from the executor functions, as HTTP answers. Messages are already scrubbed by AdsError. */
const STATUS_BY_CODE: Record<string, number> = {
  not_found: 404, self_approval: 403, self_go_live: 403, short_id: 400,
  wrong_state: 409, stale_version: 409, bad_transition: 409, no_read_back: 409, not_approved: 409,
};

export function sendError(err: unknown, res: express.Response, next: express.NextFunction): void {
  if (err instanceof HttpError) { res.status(err.status).json({ code: err.code, message: err.message, ...err.extra }); return; }
  if (err instanceof AdsError && err.kind === 'refused') {
    const code = err.code ?? 'refused';
    res.status(STATUS_BY_CODE[code] ?? 400).json({ code: code.toUpperCase(), message: err.message });
    return;
  }
  next(err);
}

/** Wraps a handler so thrown HttpError / AdsError become JSON answers; anything else goes to the app's 500 handler. */
export const route = (fn: (req: any, res: any) => Promise<unknown>): express.RequestHandler => (req, res, next) => { fn(req, res).catch((e) => sendError(e, res, next)); };

export function caller(req: any): Caller {
  const u = req.user ?? {};
  const roles: string[] = Array.isArray(u.roles) ? u.roles : [];
  const header: string = req.headers?.authorization ?? '';
  return { id: String(u.oid ?? '').toLowerCase(), name: String(u.name ?? ''), email: String(u.email ?? ''), roles, isAdmin: roles.includes('admin'), token: header.replace(/^Bearer\s+/i, '') };
}

/** Use after the sign-in middleware. The role is read from the verified token, never from the request body. */
export const adminOnly: express.RequestHandler = (req, res, next) => {
  if (!caller(req).isAdmin) { res.status(403).json({ code: 'FORBIDDEN', message: 'Only an admin can do this' }); return; }
  next();
};

export const needDb = (deps: ApiDeps): QTx => {
  if (!deps.db) throw new HttpError(503, 'NOT_CONFIGURED', 'Ads are not enabled');
  return deps.db;
};

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const NIL_UUID = '00000000-0000-0000-0000-000000000000';

export const asId = (v: unknown): string => {
  if (typeof v !== 'string' || !UUID_RE.test(v)) throw new HttpError(404, 'NOT_FOUND', 'No such plan');
  return v.toLowerCase();
};

/** Remembers a signed-in person's display name once, so a plan can show "Ana" instead of an id. No new table: one audit note. */
export async function rememberCaller(db: QTx, c: Caller): Promise<void> {
  const seen = await db.query("SELECT 1 FROM ad_audit WHERE action = 'actor_name' AND actor = $1 AND detail->>'name' = $2 LIMIT 1", [c.id, c.name]);
  if (seen.rows.length) return;
  await note(db, { actor: c.id, actor_type: 'user' }, 'actor_name', undefined, { name: c.name });
}

export async function namesFor(db: Q, ids: Array<string | null | undefined>): Promise<Map<string, string>> {
  const want = [...new Set(ids.filter((x): x is string => !!x))];
  const out = new Map<string, string>();
  if (!want.length) return out;
  const { rows } = await db.query("SELECT DISTINCT ON (actor) actor, detail->>'name' AS name FROM ad_audit WHERE action = 'actor_name' AND actor = ANY($1::text[]) ORDER BY actor, at DESC", [want]);
  for (const r of rows) if (r.name) out.set(r.actor, r.name);
  return out;
}

export const person = (id: string | null | undefined, names: Map<string, string>): { id: string; name: string } | null =>
  id ? { id, name: names.get(id) ?? '' } : null;

/** One job per plan and minute: a double click queues once. */
export const minuteKey = (prefix: string, planId: string, at: Date): string => `${prefix}:${planId}:${Math.floor(at.getTime() / 60_000)}`;
