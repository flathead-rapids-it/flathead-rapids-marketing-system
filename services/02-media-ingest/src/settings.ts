// Runtime switch: "Require verified email for uploads". An admin changes it in the Marketing portal.
// Source of truth is the upload_settings table. With no row, the Terraform value (REQUIRE_VERIFIED_CONTACT)
// is the default. If the table cannot be read, the answer is "required" (fail closed).
// shortcut: the 30 s cache is per Lambda instance, so another instance can lag up to 30 s after a change.
import { db } from './db/client.js';

export const KEY = 'require_verified_contact';
export const CACHE_MS = 30_000;

let cache: { value: boolean; at: number } | null = null;

export const envDefault = (env = process.env) => env.REQUIRE_VERIFIED_CONTACT === 'true';
export const resetSettingsCache = () => {
  cache = null;
};

/** Is a verified contact needed to upload? Cached 30 s. Read errors give true and are not cached. */
export async function identityRequired(env = process.env, now = Date.now()): Promise<boolean> {
  if (cache && now - cache.at < CACHE_MS) return cache.value;
  try {
    const { rows } = await db.query('SELECT value FROM upload_settings WHERE key = $1', [KEY]);
    const value = rows[0] ? rows[0].value === 'true' : envDefault(env);
    cache = { value, at: now };
    return value;
  } catch (err) {
    console.error('upload setting read failed', (err as Error)?.name); // name only
    return true;
  }
}

export type Setting = { required: boolean; source: 'setting' | 'default'; updated_at: string | null; updated_by_name: string | null };

/** Fresh read for the admin screen (no cache). Throws when the table cannot be read. */
export async function readSetting(env = process.env): Promise<Setting> {
  const { rows } = await db.query('SELECT value, updated_at, updated_by_name FROM upload_settings WHERE key = $1', [KEY]);
  const r = rows[0];
  if (!r) return { required: envDefault(env), source: 'default', updated_at: null, updated_by_name: null };
  return { required: r.value === 'true', source: 'setting', updated_at: new Date(r.updated_at).toISOString(), updated_by_name: r.updated_by_name ?? null };
}

/** Saves the switch and one audit row (who, when, old, new). Undoes the change if the audit row fails. */
export async function writeSetting(required: boolean, actor: { oid: string; name?: string }, env = process.env): Promise<Setting> {
  const before = await readSetting(env);
  const next = String(required);
  const prev = String(before.required);
  const name = (actor.name ?? '').slice(0, 120) || null;
  await db.query(
    `INSERT INTO upload_settings (key, value, updated_by, updated_by_name, updated_at) VALUES ($1, $2, $3, $4, NOW())
     ON CONFLICT (key) DO UPDATE SET value = $2, updated_by = $3, updated_by_name = $4, updated_at = NOW()`,
    [KEY, next, actor.oid, name]
  );
  try {
    await db.query(
      'INSERT INTO upload_settings_audit (key, old_value, new_value, changed_by, changed_by_name) VALUES ($1, $2, $3, $4, $5)',
      [KEY, prev, next, actor.oid, name]
    );
  } catch (err) {
    if (before.source === 'setting') {
      await db.query('UPDATE upload_settings SET value = $2 WHERE key = $1', [KEY, prev]).catch(() => {});
    } else {
      await db.query('DELETE FROM upload_settings WHERE key = $1', [KEY]).catch(() => {});
    }
    throw err;
  }
  cache = { value: required, at: Date.now() };
  return readSetting(env);
}
