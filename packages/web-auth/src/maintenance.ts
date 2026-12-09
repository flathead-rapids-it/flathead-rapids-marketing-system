// "Under construction" switch shared by both sites. The switch is a small file,
// /maintenance.json, in each site's S3 bucket. Flip it with scripts/maintenance.sh
// or the Maintenance mode workflow; no code deploy is needed. Pure helpers, easy to test.

export type Maintenance = {
  on: boolean;
  /** Shown big. Falls back to DEFAULT_MESSAGE. */
  message: string;
  /** Optional, for example "Back around 3:30 PM Mountain". */
  eta: string;
};

export const DEFAULT_MESSAGE = 'We are making the site better. Please check back soon.';

export const MAINTENANCE_OFF: Maintenance = { on: false, message: '', eta: '' };

/** Reads the JSON file. Anything odd means OFF, so a broken file never locks people out. */
export function parseMaintenance(raw: unknown): Maintenance {
  if (!raw || typeof raw !== 'object') return MAINTENANCE_OFF;
  const r = raw as Record<string, unknown>;
  if (r.on !== true) return MAINTENANCE_OFF;
  const text = (v: unknown) => (typeof v === 'string' ? v.trim().slice(0, 300) : '');
  return { on: true, message: text(r.message) || DEFAULT_MESSAGE, eta: text(r.eta) };
}

/** What the gate shows: the page, the page with an admin banner, or the maintenance page. */
export type GateView = 'open' | 'banner' | 'block';

export function gateView(m: Maintenance, isAdmin: boolean): GateView {
  if (!m.on) return 'open';
  return isAdmin ? 'banner' : 'block';
}
