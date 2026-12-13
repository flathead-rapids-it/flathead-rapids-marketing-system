// The service's clock. Code that needs "now" or "today" calls these, so tests can freeze time
// (test/helpers/clock.ts). Database defaults (NOW()) are not affected.
let nowFn: () => Date = () => new Date();

export const now = (): Date => nowFn();
export const setClock = (fn: (() => Date) | null) => { nowFn = fn ?? (() => new Date()); };

/** Today's date (YYYY-MM-DD) in the club's zone. shortcut: fixed America/Denver, move to mail_settings.timezone with M2b. */
export function today(zone = 'America/Denver'): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now());
}
