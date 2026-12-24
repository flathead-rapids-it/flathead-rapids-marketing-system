// Geo routes, backed by the adapter registry. Stub level (A2a): no database, no credentials.
//   GET  /geo/platforms  what each registered adapter supports (its capabilities)
//   POST /geo/validate   neutral checks only (validateGeo), no platform call
//   POST /geo/resolve    one platform's places for a neutral geo. Needs a resolve context; 503 until one is supplied.
import express from 'express';
import { validateGeo, type GeoTargeting, type ResolveContext } from '@frys/ads-core';
import type { AdapterRegistry } from '../adapters/index.js';

export interface GeoDeps {
  adapters: AdapterRegistry;
  /** Builds the guarded context (credentials, account, guard). Unset in A2a: resolve is refused. */
  resolveContext?: (platform: string) => Promise<ResolveContext>;
}

const ah = (fn: (req: any, res: any) => Promise<unknown>): express.RequestHandler => (req, res, next) => { fn(req, res).catch(next); };

export function createGeoRouter(deps: GeoDeps, auth: express.RequestHandler): express.Router {
  const r = express.Router();

  r.get('/geo/platforms', auth, (_req, res) => {
    res.json({
      data: deps.adapters.list().map((a) => ({ platform: a.platform, channels: a.channels, capabilities: a.capabilities })),
    });
  });

  r.post('/geo/validate', auth, (req, res) => {
    const geo = req.body?.geo as GeoTargeting | undefined;
    if (!geo || typeof geo !== 'object') return res.status(400).json({ code: 'BAD_REQUEST', message: 'Send { "geo": { ... } }' });
    const issues = validateGeo(geo, { ownerAckInternational: req.body?.owner_ack_international === true });
    res.json({ ok: issues.length === 0, issues });
  });

  r.post('/geo/resolve', auth, ah(async (req, res) => {
    const { platform, geo } = (req.body ?? {}) as { platform?: string; geo?: GeoTargeting };
    if (typeof platform !== 'string' || !geo || typeof geo !== 'object') {
      return res.status(400).json({ code: 'BAD_REQUEST', message: 'Send { "platform": "...", "geo": { ... } }' });
    }
    const adapter = deps.adapters.get(platform);
    if (!adapter) return res.status(404).json({ code: 'NO_ADAPTER', message: `No adapter for ${platform}` });
    const issues = validateGeo(geo, { ownerAckInternational: req.body?.owner_ack_international === true });
    if (issues.length) return res.status(400).json({ code: 'BAD_GEO', message: 'The geo is not valid', issues });
    if (!deps.resolveContext) return res.status(503).json({ code: 'NOT_CONFIGURED', message: 'Ads are not enabled' });
    res.json({ data: await adapter.resolve(geo, await deps.resolveContext(platform)) });
  }));

  return r;
}
