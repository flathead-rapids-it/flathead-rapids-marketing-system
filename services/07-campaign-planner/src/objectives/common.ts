// Small shared helpers for the objective routes. Same answers as the old campaign routes.
import type { NextFunction, Request, Response } from 'express';
import type { AuthUser } from '@frys/auth-middleware';
import type { Db } from '@frys/db';
import type { PublisherClient, StudioClient } from '../clients.js';
import type { SchedulerPort } from '../scheduler.js';
import { FB_REQUIRED_MESSAGE } from './validate.js';

export interface ObjDeps {
  db: Pick<Db, 'query'>;
  studio: StudioClient;
  publisher: PublisherClient;
  authConfig: { tenantId: string; clientId: string };
  /** The timer service. Unset: schedule routes answer 503. */
  scheduler?: SchedulerPort;
  /** Asks Analytics for the numbers of a scorecard. Unset: the scorecard says Analytics is not set up. */
  analytics?: import('./analytics-client.js').AnalyticsClient;
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const isManager = (u: AuthUser) => u.roles.includes('marketing_manager') || u.roles.includes('admin');
export const isAdmin = (u: AuthUser) => u.roles.includes('admin');

export type AuthedRequest = Request & { user: AuthUser };
type Handler = (req: AuthedRequest, res: Response) => Promise<unknown>;
export const h = (fn: Handler) => (req: Request, res: Response, next: NextFunction) =>
  fn(req as AuthedRequest, res).catch((err) => {
    // Log the message only: errors from the database client can carry connection details.
    console.error('campaign-planner error', { path: req.path, err: String((err as Error)?.message ?? err) });
    if (!res.headersSent) res.status(500).json({ code: 'INTERNAL', message: 'Something went wrong' });
    else next(err);
  });

export const bad = (res: Response, message: string) => res.status(400).json({ code: 'BAD_REQUEST', message });
export const objNotFound = (res: Response) => res.status(404).json({ code: 'NOT_FOUND', message: 'Objective not found' });
export const itemNotFound = (res: Response) => res.status(404).json({ code: 'NOT_FOUND', message: 'Post not found' });
export const conflict = (res: Response, code: string, message: string, extra: object = {}) => res.status(409).json({ code, message, ...extra });
/** Instagram without Facebook. 400 when a person is saving the channels, 409 when an existing post is submitted, approved, scheduled or posted. */
export const fbRequired = (res: Response, status: 400 | 409 = 400) => res.status(status).json({ code: 'FB_REQUIRED', message: FB_REQUIRED_MESSAGE });

// Same limits the Publisher checks at post time.
const IG_MIN_RATIO = 0.8;
const IG_MAX_RATIO = 1.91;
/** A message when the size is outside Instagram's range, else undefined. A size that is unknown passes. */
export function instagramRatioProblem(width?: number, height?: number): string | undefined {
  if (!width || !height) return undefined;
  const ratio = width / height;
  if (ratio >= IG_MIN_RATIO && ratio <= IG_MAX_RATIO) return undefined;
  return `Instagram feed photos need a ratio from 4:5 to 1.91:1. This image is ${width}x${height} (${ratio.toFixed(2)}). Tall 9:16 images are for Reels and Stories, which this system cannot post yet. Pick another size or remove Instagram.`;
}
