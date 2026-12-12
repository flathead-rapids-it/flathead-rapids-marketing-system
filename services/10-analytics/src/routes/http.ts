// Small request helpers for the read routes: validated query values and one error type for 4xx answers.
import type express from 'express';
import { DEFS, isDerivedName } from '../rollup/index.js';
import { addDays, daysBetween, isDay, todayDenver } from '../rollup/dates.js';

export class HttpError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}
export const bad = (message: string) => new HttpError(400, 'BAD_REQUEST', message);

export const ah = (fn: (req: any, res: any) => Promise<unknown>): express.RequestHandler => (req, res, next) => { fn(req, res).catch(next); };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);

export function uuidParam(v: unknown, name = 'id'): string {
  if (!isUuid(v)) throw bad(`${name} must be a UUID`);
  return v.toLowerCase();
}

/** A query value that must be one plain string. */
export function qstr(req: express.Request, name: string, max = 200): string | undefined {
  const v = req.query[name];
  if (v === undefined || v === '') return undefined;
  if (typeof v !== 'string') throw bad(`${name} must be a single value`);
  if (v.length > max) throw bad(`${name} is too long`);
  return v;
}

export function qenum<T extends string>(req: express.Request, name: string, allowed: readonly T[], dflt?: T): T | undefined {
  const v = qstr(req, name);
  if (v === undefined) return dflt;
  if (!(allowed as readonly string[]).includes(v)) throw bad(`${name} must be one of ${allowed.join(', ')}`);
  return v as T;
}

/** ?compare= is "none" or a comma list of prev and yoy (previous period, same days a year ago). Anything else is a 400. */
export function qcompare(req: express.Request, dflt: { prev: boolean; yoy: boolean }): { prev: boolean; yoy: boolean } {
  const v = qstr(req, 'compare');
  if (v === undefined) return dflt;
  if (v === 'none') return { prev: false, yoy: false };
  const parts = v.split(',');
  if (!parts.every((p) => p === 'prev' || p === 'yoy')) throw bad('compare must be none, or prev and yoy separated by a comma');
  return { prev: parts.includes('prev'), yoy: parts.includes('yoy') };
}

const NAME = /^[a-z0-9_]+$/;
export function qname(req: express.Request, name: string): string | undefined {
  const v = qstr(req, name, 64);
  if (v !== undefined && !NAME.test(v)) throw bad(`${name} is not a valid name`);
  return v;
}

/** A metric the API can serve: a registry metric or a derived name. */
export function qmetric(req: express.Request, name = 'metric', required = true): string | undefined {
  const m = qname(req, name);
  if (m === undefined) {
    if (required) throw bad(`${name} is required`);
    return undefined;
  }
  if (!DEFS.has(m) && !isDerivedName(m)) throw bad(`Unknown metric: ${m}`);
  return m;
}

export const MAX_DAYS = 400;

/** from and to are calendar days. Default: the last 28 days ending today (America/Denver). */
export function qrange(req: express.Request, dflt?: { from: string; to: string }): { from: string; to: string } {
  const f = qstr(req, 'from');
  const t = qstr(req, 'to');
  if ((f !== undefined && !isDay(f)) || (t !== undefined && !isDay(t))) throw bad('from and to must be dates (YYYY-MM-DD)');
  const to = t ?? dflt?.to ?? todayDenver();
  const from = f ?? dflt?.from ?? addDays(to, -27);
  if (from > to) throw bad('from must not be after to');
  if (daysBetween(from, to) + 1 > MAX_DAYS) throw bad(`The range may cover at most ${MAX_DAYS} days`);
  return { from, to };
}

export function qlimit(req: express.Request, dflt: number, max: number): number {
  const v = qstr(req, 'limit', 6);
  if (v === undefined) return dflt;
  if (!/^\d+$/.test(v) || Number(v) < 1 || Number(v) > max) throw bad(`limit must be 1 to ${max}`);
  return Number(v);
}

/** Reads are private and cached for a minute (design section 8). */
export const cacheable = (res: express.Response): void => { res.set('Cache-Control', 'private, max-age=60'); };
