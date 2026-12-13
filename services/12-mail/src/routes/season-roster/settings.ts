// mail_settings (data model v3, 3.12 and design 3.2). Staff read, only an admin writes (design section 10).
import { Router } from 'express';
import { actorOf, adminOnly, staff } from '../../lib/auth.js';
import { getStore } from '../../lib/db.js';
import { badRequest } from '../../lib/errors.js';
import { h } from '../../lib/http.js';
import { SETTING_KEYS, SETTING_NAMES } from '../../lib/settings.js';
import { inTransaction } from '../../lib/tx.js';
import { bodyObject, onlyKeys } from '../../lib/validate.js';

export const router = Router();

router.get('/settings', staff(), h(async (_req, res) => {
  const { rows } = await getStore().query(`SELECT key, value, updated_by, updated_at FROM mail_settings`);
  const saved = new Map(rows.map((r) => [r.key as string, r]));
  res.json({
    data: SETTING_NAMES.map((key) => ({
      key,
      value: saved.get(key)?.value ?? SETTING_KEYS[key].default,
      default: SETTING_KEYS[key].default,
      is_default: (saved.get(key)?.value ?? SETTING_KEYS[key].default) === SETTING_KEYS[key].default,
      updated_by: saved.get(key)?.updated_by ?? null,
      updated_at: saved.get(key)?.updated_at ?? null,
    })),
  });
}));

// PATCH /settings { timezone: "America/Denver", daily_cap: 4000 }  Every key is checked before any is written.
// A value of null writes the default back (the database role may not delete).
router.patch('/settings', adminOnly(), h(async (req, res) => {
  const b = bodyObject(req.body);
  onlyKeys(b, SETTING_NAMES);
  const keys = Object.keys(b);
  if (!keys.length) throw badRequest('Send at least one setting');
  const next = new Map<string, string>();
  for (const k of keys) next.set(k, b[k] === null ? SETTING_KEYS[k].default : SETTING_KEYS[k].check(b[k]));
  const actor = actorOf(req);
  await inTransaction(getStore(), async (q) => {
    for (const [k, v] of next) {
      await q.query(
        `INSERT INTO mail_settings (key, value, updated_by, updated_at) VALUES ($1, $2, $3, NOW())
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
        [k, v, actor]
      );
    }
  });
  res.json({ data: keys });
}));
