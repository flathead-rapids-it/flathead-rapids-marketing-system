// Credentials page API (Settings > Credentials). ADMIN ONLY on every route.
//   GET  /credentials                      every channel: set or not, fields present, last changed, status. NEVER a value.
//   GET  /credentials/:id                  one channel
//   PUT  /credentials/:id/fields/:field    {value}  write-only: puts the value in Secrets Manager; the answer is the channel's metadata
//   POST /credentials/:id/check            one read-only platform call; answers with non-secret facts and sets the status
//   POST /credentials/:provider/authorize, GET /credentials/:provider/callback   OAuth grant, see credentials/oauth-grant.ts
// Rules: a secret value is never returned, logged or put in an audit row. Every write and check writes an ad_audit row
// (who, channel, field, when; no values). The status comes from the audit rows: a check sets it, a later write resets it to unchecked.
import express from 'express';
import { runCheck, type CheckResult, type Fetch } from '../credentials/checks.js';
import { mountOAuthGrant, PROVIDERS, type GrantConfig } from '../credentials/oauth-grant.js';
import { channelById, CHANNELS, MAX_VALUE, type ChannelDef } from '../credentials/catalog.js';
import { note } from '../executor/plans.js';
import { HttpError, adminOnly, caller, namesFor, needDb, person, rememberCaller, route, type ApiDeps } from './common.js';

/** What the routes need from Secrets Manager. The real one is in routes/wire.ts. */
export interface SecretStore {
  describe(name: string): Promise<{ hasValue: boolean; changedAt: string | null }>;
  read(name: string): Promise<string | null>;
  write(name: string, value: string): Promise<void>;
}

export interface CredentialsDeps extends ApiDeps {
  secrets?: SecretStore;
  /** channel id to Secrets Manager name (CREDENTIAL_SECRET_NAMES, set by Terraform). A channel not listed is not managed here. */
  secretNames?: Record<string, string>;
  fetch?: Fetch;
  /** OAuth grant settings per provider id (credentials/oauth-grant.ts, set by Terraform). A provider not listed answers 503. */
  grants?: Record<string, GrantConfig>;
  /** Clock for the grant state; tests set it. */
  now?: () => Date;
}

type Status = 'ok' | 'needs_auth' | 'unchecked';
const STALE_GRACE_MS = 60_000;

/** The X production and X sandbox secrets must never hold the same keys (review M4). */
const TWIN: Record<string, string> = { x_ads: 'x_sandbox', x_sandbox: 'x_ads' };

/** Parses a stored value into its fields. Never throws; a value that is not what we expect reads as malformed. */
export function parseStored(def: ChannelDef, raw: string | null): { values: Record<string, string>; malformed: boolean } {
  if (!raw) return { values: {}, malformed: false };
  if (def.format === 'plain') return { values: { token: raw.trim() }, malformed: false };
  try {
    const o = JSON.parse(raw);
    if (!o || typeof o !== 'object' || Array.isArray(o)) return { values: {}, malformed: true };
    const values: Record<string, string> = {};
    for (const [k, v] of Object.entries(o)) if (typeof v === 'string' && v) values[k] = v;
    return { values, malformed: false };
  } catch { return { values: {}, malformed: true }; }
}

export function createCredentialsRouter(deps: CredentialsDeps, auth: express.RequestHandler): express.Router {
  const r = express.Router();
  const doFetch: Fetch = deps.fetch ?? ((url, init) => (globalThis.fetch as any)(url, init));

  const managed = (id: string): { def: ChannelDef; secretName: string } => {
    const def = channelById(id);
    const secretName = def && deps.secretNames?.[def.id];
    if (!def || !secretName) throw new HttpError(404, 'NOT_FOUND', 'No such channel');
    return { def, secretName };
  };
  /** True when a secret-kind field in `values` equals the same field in the twin channel (X production vs X sandbox). Compares in memory, returns no value. */
  async function twinShares(def: ChannelDef, values: Record<string, string>, s: SecretStore): Promise<boolean> {
    const twinDef = channelById(TWIN[def.id] ?? '');
    const twinName = twinDef && deps.secretNames?.[twinDef.id];
    if (!twinDef || !twinName || !(await s.describe(twinName)).hasValue) return false;
    const other = parseStored(twinDef, await s.read(twinName)).values;
    return def.fields.some((f) => f.kind === 'secret' && !!values[f.key] && values[f.key] === other[f.key]);
  }
  const store = (): SecretStore => {
    if (!deps.secrets) throw new HttpError(503, 'NOT_CONFIGURED', 'Credentials are not connected to Secrets Manager here');
    return deps.secrets;
  };

  mountOAuthGrant(r, deps, auth, {
    store, now: () => (deps.now ?? (() => new Date()))(), parse: (channel, raw) => parseStored(channelById(channel)!, raw),
    secretName: (channel) => managed(channel).secretName,
  });

  const grantProvider = (channel: string) => Object.values(PROVIDERS).find((p) => p.channel === channel);
  const grantFor = (channel: string) => {
    const p = grantProvider(channel);
    const c = p && deps.grants?.[p.id];
    return p && c ? { provider: p.id, redirect_uri: c.redirectUri, region: c.region } : null;
  };

  async function auditState(): Promise<Map<string, { status: Status; checked_at: string | null; summary: string | null; changed_by: string | null; changed_at: string | null }>> {
    const db = needDb(deps);
    const rows = (await db.query(
      `SELECT detail->>'channel' AS channel, action, actor, at, detail->>'status' AS status, detail->>'summary' AS summary
       FROM ad_audit WHERE action IN ('credential_write', 'credential_write_failed', 'credential_check') AND detail->>'channel' IS NOT NULL ORDER BY at DESC LIMIT 500`)).rows;
    const out = new Map<string, any>();
    const failed = new Map<string, number>(); // channel -> failed writes seen (newer first) not yet paired with their write row
    for (const x of rows) {
      const e = out.get(x.channel) ?? { status: null, checked_at: null, summary: null, changed_by: null, changed_at: null };
      // Rows are newest first. The first row of each kind decides.
      // A 'credential_write_failed' row cancels the write row just before it (the audit row goes first, the write can still fail).
      if (x.action === 'credential_write_failed') failed.set(x.channel, (failed.get(x.channel) ?? 0) + 1);
      else if (x.action === 'credential_write' && (failed.get(x.channel) ?? 0) > 0) failed.set(x.channel, failed.get(x.channel)! - 1);
      else if (x.action === 'credential_write' && !e.changed_at) { e.changed_by = x.actor; e.changed_at = new Date(x.at).toISOString(); if (e.status === null) e.status = 'unchecked'; }
      if (x.action === 'credential_check' && !e.checked_at) {
        e.checked_at = new Date(x.at).toISOString(); e.summary = x.summary;
        if (e.status === null) e.status = x.status === 'ok' || x.status === 'needs_auth' ? x.status : 'unchecked';
      }
      out.set(x.channel, e);
    }
    return out;
  }

  async function view(def: ChannelDef, secretName: string, state: Awaited<ReturnType<typeof auditState>>, names: Map<string, string>) {
    const meta = await store().describe(secretName);
    let present: Record<string, string> = {};
    let malformed = false;
    if (meta.hasValue) ({ values: present, malformed } = parseStored(def, await store().read(secretName)));
    const fields = def.fields.map((f) => ({ key: f.key, label: f.label, kind: f.kind, required: f.required, help: f.help, present: !!present[f.key] }));
    const set = fields.filter((f) => f.required).every((f) => f.present);
    const s = state.get(def.id);
    // The value can change outside this page (the owner's terminal). When Secrets Manager says it changed after the last
    // check, the old status no longer describes it. shortcut: 60 s of tolerance for clock difference between Secrets Manager and the database.
    const stale = !!(meta.changedAt && s?.checked_at && Date.parse(meta.changedAt) > Date.parse(s.checked_at) + STALE_GRACE_MS);
    return {
      id: def.id, label: def.label, group: def.group, help: def.help, secret_name: secretName,
      set, malformed, fields,
      changed_at: meta.changedAt, changed_by: person(s?.changed_by, names),
      status: (set && !stale ? (s?.status ?? 'unchecked') : 'unchecked') as Status, status_stale: stale && set,
      last_check: s?.checked_at ? { at: s.checked_at, summary: s.summary ?? '' } : null,
      // Not a secret: the return URL the owner registers with the platform. Only a channel with a grant provider has one.
      ...(grantProvider(def.id) ? { grant: grantFor(def.id) } : {}),
    };
  }

  async function viewOne(def: ChannelDef, secretName: string) {
    const state = await auditState();
    const names = await namesFor(needDb(deps), [...state.values()].map((x) => x.changed_by));
    return view(def, secretName, state, names);
  }

  r.get('/credentials', auth, adminOnly, route(async (_req, res) => {
    const state = await auditState();
    const names = await namesFor(needDb(deps), [...state.values()].map((x) => x.changed_by));
    const data = [];
    for (const def of CHANNELS) {
      const secretName = deps.secretNames?.[def.id];
      if (secretName) data.push(await view(def, secretName, state, names));
    }
    res.json({ data });
  }));

  r.get('/credentials/:id', auth, adminOnly, route(async (req, res) => {
    const { def, secretName } = managed(String(req.params.id));
    res.json({ data: await viewOne(def, secretName) });
  }));

  r.put('/credentials/:id/fields/:field', auth, adminOnly, route(async (req, res) => {
    const db = needDb(deps);
    const { def, secretName } = managed(String(req.params.id));
    const field = def.fields.find((f) => f.key === String(req.params.field));
    if (!field) throw new HttpError(404, 'NOT_FOUND', 'No such field');
    const v = req.body?.value;
    if (typeof v !== 'string') throw new HttpError(400, 'BAD_REQUEST', 'value must be text');
    const value = v.trim();
    if (!value) throw new HttpError(400, 'BAD_REQUEST', 'value cannot be empty');
    if (value.length > MAX_VALUE) throw new HttpError(400, 'BAD_REQUEST', `value is longer than ${MAX_VALUE} characters`);
    if (/[\u0000-\u001f\u007f]/.test(value)) throw new HttpError(400, 'BAD_REQUEST', 'value cannot contain line breaks or control characters');
    const s = store();
    let next = value;
    if (def.format === 'json') {
      const cur = (await s.describe(secretName)).hasValue ? parseStored(def, await s.read(secretName)) : { values: {}, malformed: false };
      if (cur.malformed) throw new HttpError(409, 'WRONG_STATE', 'The stored value is not the expected JSON. Replace it from your own terminal (see the handover doc).');
      next = JSON.stringify({ ...cur.values, [field.key]: value });
    }
    if (field.kind === 'secret' && (await twinShares(def, { [field.key]: value }, s))) {
      throw new HttpError(409, 'WRONG_LANE', 'This is the same value as in the other X channel (production and sandbox keys must differ). Nothing was saved.');
    }
    const c = caller(req);
    await rememberCaller(db, c);
    // The audit row goes first: no change can happen without a row. It holds names only.
    await note(db, { actor: c.id, actor_type: 'user' }, 'credential_write', undefined, { channel: def.id, field: field.key });
    try { await s.write(secretName, next); } catch {
      console.error('credential write failed'); // no detail: an SDK message may name the secret
      await note(db, { actor: c.id, actor_type: 'user' }, 'credential_write_failed', undefined, { channel: def.id, field: field.key }).catch(() => undefined);
      throw new HttpError(502, 'WRITE_FAILED', 'Secrets Manager did not accept the change. Nothing was changed that we know of. Try again.');
    }
    res.json({ data: await viewOne(def, secretName) });
  }));

  r.post('/credentials/:id/check', auth, adminOnly, route(async (req, res) => {
    const db = needDb(deps);
    const { def, secretName } = managed(String(req.params.id));
    const s = store();
    const stored = (await s.describe(secretName)).hasValue ? parseStored(def, await s.read(secretName)) : { values: {}, malformed: false };
    const result: CheckResult = stored.malformed
      ? { status: 'error', summary: 'The stored value is not the expected JSON.', facts: [] }
      : (await twinShares(def, stored.values, s))
        ? { status: 'error', summary: 'These keys are also stored in the other X channel. Production and sandbox keys must differ.', facts: [] }
        : await runCheck(def.id, stored.values, doFetch);
    const c = caller(req);
    await rememberCaller(db, c);
    // Only the status word and the short summary are kept. Facts (scopes, account names) go to the screen once and are not stored.
    await note(db, { actor: c.id, actor_type: 'user' }, 'credential_check', undefined, { channel: def.id, status: result.status, summary: result.summary });
    res.json({ data: { result, credential: await viewOne(def, secretName) } });
  }));

  return r;
}
