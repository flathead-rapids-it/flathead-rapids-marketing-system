// Which flags a person may set, and to what. Shared by the API (PUT /flags/:key) and the kill Lambda (action set_flag), so both
// refuse the same things. spend_lock belongs to the spend code; nothing else is a switch.
import { AD_PLATFORMS } from '@frys/ads-core';

export const BOOL_FLAGS = ['ads_enabled', 'live_allowed', 'test_run'];
export const CAP_FLAG = 'monthly_cap_cents';

export type FlagCheck = { ok: true; value: string } | { ok: false; status: 400 | 404; code: 'BAD_REQUEST' | 'NOT_FOUND'; message: string };

export function checkFlag(key: string, v: unknown): FlagCheck {
  if (BOOL_FLAGS.includes(key) || key.startsWith('enabled:')) {
    if (key.startsWith('enabled:') && !(AD_PLATFORMS as readonly string[]).includes(key.slice(8))) return { ok: false, status: 404, code: 'NOT_FOUND', message: 'No such flag' };
    if (typeof v !== 'boolean') return { ok: false, status: 400, code: 'BAD_REQUEST', message: 'value must be true or false' };
    return { ok: true, value: v ? 'true' : 'false' };
  }
  if (key === CAP_FLAG) {
    if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) return { ok: false, status: 400, code: 'BAD_REQUEST', message: 'value must be a whole number of cents, 0 or more' };
    return { ok: true, value: String(v) };
  }
  return { ok: false, status: 404, code: 'NOT_FOUND', message: 'No such flag' };
}
