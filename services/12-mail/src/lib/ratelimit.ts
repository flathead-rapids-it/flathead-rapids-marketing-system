// A small fixed-window limiter for the public routes. API Gateway already limits the public route
// (5 requests a second, burst 10, infra/terraform). This adds a per-caller cap inside the function.
// shortcut: counts live in the memory of one Lambda instance, so each warm instance counts on its own. That is enough
// to stop one phone or one script from hammering a write route. Move to a DynamoDB counter if a real attack shows up.
import { now } from './clock.js';

const windows = new Map<string, { start: number; n: number }>();
const MAX_KEYS = 5000;

/** True when the call is allowed. `key` is for example "post:<ip>". */
export function allow(key: string, limit: number, windowMs: number): boolean {
  const t = now().getTime();
  const w = windows.get(key);
  if (!w || t - w.start >= windowMs) {
    if (windows.size >= MAX_KEYS) windows.clear(); // never grow without bound
    windows.set(key, { start: t, n: 1 });
    return true;
  }
  w.n += 1;
  return w.n <= limit;
}

export const resetRateLimits = () => windows.clear();
