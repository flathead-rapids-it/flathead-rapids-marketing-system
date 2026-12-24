// Thin table access for the ads manager (slice A2b). Tables only: no spend rules, no kill switch, no executor.
// Those live in the executor (D1) and kill (K1) slices and call these functions.
// Every statement is parameterised. `Q` is the shape of @frys/db's Db, so the real client fits.

import { randomUUID } from 'node:crypto';

export interface Q {
  query(text: string, params?: unknown[]): Promise<{ rows: any[] }>;
}
/** A handle that can also run several statements in one transaction (@frys/db Db.transaction). */
export interface QTx extends Q {
  transaction<T>(fn: (tx: Q) => Promise<T>): Promise<T>;
}

export type ActorType = 'user' | 'system' | 'owner_cli';
export interface Actor { actor: string; actor_type: ActorType }

// ---- flags -----------------------------------------------------------------

/** Only the exact text 'true' is on. A missing key, 'false', or anything else is off. */
export async function getFlag(q: Q, key: string): Promise<string | null> {
  const { rows } = await q.query('SELECT value FROM ad_flags WHERE key = $1', [key]);
  return rows[0]?.value ?? null;
}

export async function flagIsOn(q: Q, key: string): Promise<boolean> {
  return (await getFlag(q, key)) === 'true';
}

/** Sets a flag AND writes its audit row in one transaction (review 4.7): both happen or neither. */
export async function setFlag(db: QTx, key: string, value: string, who: Actor): Promise<void> {
  await db.transaction(async (tx) => {
    const old = await getFlag(tx, key);
    await tx.query(
      `INSERT INTO ad_flags (key, value, updated_at, updated_by) VALUES ($1, $2, NOW(), $3)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW(), updated_by = EXCLUDED.updated_by`,
      [key, value, who.actor],
    );
    await tx.query(
      `INSERT INTO ad_audit (id, actor, actor_type, action, phase, detail, result)
       VALUES ($1, $2, $3, 'flag_set', 'note', $4::jsonb, 'ok')`,
      [randomUUID(), who.actor, who.actor_type, JSON.stringify({ key, old, new: value })],
    );
  });
}

// ---- audit (append-only: a call writes 'started' before and 'finished' after) ----

export interface AuditCall extends Actor { action: string; plan_id?: string; platform?: string; detail?: unknown }

/** Written BEFORE the platform call. Returns the call_id that the finished row must carry. */
export async function auditStarted(q: Q, c: AuditCall): Promise<string> {
  const callId = randomUUID();
  await q.query(
    `INSERT INTO ad_audit (id, actor, actor_type, action, phase, call_id, plan_id, platform, detail)
     VALUES ($1, $2, $3, $4, 'started', $5, $6, $7, $8::jsonb)`,
    [randomUUID(), c.actor, c.actor_type, c.action, callId, c.plan_id ?? null, c.platform ?? null, JSON.stringify(c.detail ?? {})],
  );
  return callId;
}

/** Written AFTER the call. If this insert fails the caller moves the plan to failed_audit (review 4.6). */
export async function auditFinished(q: Q, callId: string, c: AuditCall, result: 'ok' | 'error' | 'unknown'): Promise<void> {
  await q.query(
    `INSERT INTO ad_audit (id, actor, actor_type, action, phase, call_id, plan_id, platform, detail, result)
     VALUES ($1, $2, $3, $4, 'finished', $5, $6, $7, $8::jsonb, $9)`,
    [randomUUID(), c.actor, c.actor_type, c.action, callId, c.plan_id ?? null, c.platform ?? null, JSON.stringify(c.detail ?? {}), result],
  );
}

// ---- spend ledger (append-only; the rules that decide a reserve are D1's) ----

export type SpendKind = 'reserve' | 'settle' | 'import';

export async function insertSpend(
  q: Q,
  r: { month: string; kind: SpendKind; cents: number; plan_id?: string; account_id?: string; tag?: string },
): Promise<void> {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(r.month)) throw new Error(`Bad month: ${r.month}`);
  if (!Number.isSafeInteger(r.cents)) throw new Error('cents must be a whole number');
  await q.query(
    'INSERT INTO ad_spend (id, month, plan_id, account_id, kind, cents, tag) VALUES ($1, $2, $3, $4, $5, $6, $7)',
    [randomUUID(), r.month, r.plan_id ?? null, r.account_id ?? null, r.kind, r.cents, r.tag ?? null],
  );
}

/** Sum of the ledger (every kind) for one month ('YYYY-MM'). Sandbox rows carry tag 'sandbox' and are left out unless asked for. */
export async function monthTotalCents(q: Q, month: string, opts: { includeSandbox?: boolean } = {}): Promise<number> {
  const { rows } = await q.query(
    `SELECT COALESCE(SUM(cents), 0)::text AS total FROM ad_spend WHERE month = $1 ${opts.includeSandbox ? '' : "AND COALESCE(tag, '') <> 'sandbox'"}`,
    [month],
  );
  return Number(rows[0].total);
}

// ---- what exists at the platform (one row per sub-call, written right after it) ----

export async function recordPlatformRef(
  q: Q,
  r: { plan_id: string; platform: string; ref_type: 'campaign' | 'group' | 'ad' | 'creative'; platform_id: string; unit_key?: string; name?: string; state?: string },
): Promise<void> {
  await q.query(
    `INSERT INTO ad_platform_refs (id, plan_id, platform, ref_type, platform_id, unit_key, name, state)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT DO NOTHING`,
    [randomUUID(), r.plan_id, r.platform, r.ref_type, r.platform_id, r.unit_key ?? null, r.name ?? null, r.state ?? 'paused'],
  );
}

export async function listPlatformRefs(q: Q, planId: string): Promise<any[]> {
  return (await q.query('SELECT * FROM ad_platform_refs WHERE plan_id = $1 ORDER BY created_at', [planId])).rows;
}
