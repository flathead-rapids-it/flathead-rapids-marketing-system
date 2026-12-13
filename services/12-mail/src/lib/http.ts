import type { NextFunction, Request, Response } from 'express';

/** Express 4 does not catch a rejected promise. This sends it to the error handler in app.ts. */
export const h = (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) => {
  fn(req, res).catch(next);
};

/** limit and offset from the query string, clamped. */
export function paging(req: Request, defaultLimit = 50, maxLimit = 200): { limit: number; offset: number } {
  const limit = Math.min(Math.max(parseInt(String(req.query.limit ?? defaultLimit), 10) || defaultLimit, 1), maxLimit);
  const offset = Math.max(parseInt(String(req.query.offset ?? '0'), 10) || 0, 0);
  return { limit, offset };
}
