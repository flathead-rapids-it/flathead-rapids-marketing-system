// Cap enforcement after a settle (and hourly). At 80% of a cap a warning note is written once a month per cap.
// Past 100% the plan (or every live plan of the account, or everything) is paused and the platform flag is switched off.
// Notices to people (notifications service 09) are not wired here: the 'cap_warning' and 'cap_stop' notes are the hook.
import { setFlag, type Actor } from '../core/repo.js';
import { killAll, pausePlanRefs, toAccount } from '../core/killswitch-logic.js';
import { monthOf, readCaps, type CapReading } from '../core/spend.js';
import type { ExecutorDeps } from './deps.js';
import { note } from './plans.js';
import { transition } from './state.js';

export interface CapsReport { readings: CapReading[]; warned: string[]; stopped: string[] }

async function alreadyWarned(deps: ExecutorDeps, key: string): Promise<boolean> {
  const { rows } = await deps.db.query("SELECT 1 FROM ad_audit WHERE action = 'cap_warning' AND detail->>'key' = $1 LIMIT 1", [key]);
  return rows.length > 0;
}

async function pauseLivePlans(deps: ExecutorDeps, where: string, param: string, who: Actor): Promise<void> {
  const { rows } = await deps.db.query(`SELECT p.id, p.status, p.account_id, p.platform FROM ad_plans p WHERE p.status IN ('live', 'live_requested') AND ${where}`, [param]);
  for (const p of rows) {
    const a = (await deps.db.query('SELECT * FROM ad_accounts WHERE id = $1', [p.account_id])).rows[0];
    if (!a) continue;
    const r = await pausePlanRefs(deps, toAccount(a), p.id, who);
    if (r.ok) await transition(deps.db, p.id, p.status, 'paused', { last_error: 'a spend cap was passed' }).catch(() => false);
    await setFlag(deps.db, `enabled:${p.platform}`, 'false', who).catch(() => undefined);
  }
}

export async function enforceCaps(deps: ExecutorDeps, who: Actor): Promise<CapsReport> {
  const month = monthOf(deps.now());
  const readings = await readCaps(deps.db, month);
  const rep: CapsReport = { readings, warned: [], stopped: [] };
  for (const r of readings) {
    const key = `${month}:${r.scope}:${r.id}`;
    if (r.level === 'warn' && !(await alreadyWarned(deps, key))) {
      await note(deps.db, who, 'cap_warning', r.scope === 'plan' ? r.id : undefined, { key, ...r });
      rep.warned.push(key);
    }
    if (r.level === 'stop') {
      await note(deps.db, who, 'cap_stop', r.scope === 'plan' ? r.id : undefined, { key, ...r });
      rep.stopped.push(key);
      if (r.scope === 'global') await killAll(deps, who);
      else if (r.scope === 'account') await pauseLivePlans(deps, 'p.account_id = $1', r.id, who);
      else await pauseLivePlans(deps, 'p.id = $1', r.id, who);
    }
  }
  return rep;
}
