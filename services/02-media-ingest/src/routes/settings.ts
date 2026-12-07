// Admin screen API for the upload switch. Admin role only (managers and volunteers get 403).
//   GET /settings/verification   -> { required, source, updated_at, updated_by_name }
//   PUT /settings/verification   { required: boolean }
import { Router } from 'express';
import { verifyToken, type AuthUser } from '@frys/auth-middleware';
import { readSetting, writeSetting } from '../settings.js';

export const settingsRouter = Router();

const authConfig = () => ({ tenantId: process.env.ENTRA_TENANT_ID!, clientId: process.env.ENTRA_CLIENT_ID! });

settingsRouter.use(async (req, res, next) => {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) return res.status(401).json({ code: 'UNAUTHORIZED', message: 'Missing bearer token' });
  let user: AuthUser;
  try {
    user = await verifyToken(header.slice(7), authConfig());
  } catch {
    return res.status(401).json({ code: 'UNAUTHORIZED', message: 'Invalid or expired token' });
  }
  if (!user.roles.includes('admin')) return res.status(403).json({ code: 'FORBIDDEN', message: 'Only an admin can change this' });
  (req as any).user = user;
  next();
});

settingsRouter.get('/verification', async (_req, res) => {
  try {
    res.json(await readSetting());
  } catch (err) {
    console.error('read setting failed', (err as Error)?.name);
    res.status(500).json({ code: 'INTERNAL', message: 'Could not read the setting.' });
  }
});

settingsRouter.put('/verification', async (req, res) => {
  const required = req.body?.required;
  if (typeof required !== 'boolean') return res.status(400).json({ code: 'BAD_REQUEST', message: 'required must be true or false' });
  const user = (req as any).user as AuthUser;
  try {
    res.json(await writeSetting(required, { oid: user.oid, name: user.name }));
  } catch (err) {
    console.error('save setting failed', (err as Error)?.name);
    res.status(500).json({ code: 'INTERNAL', message: 'Could not save the setting. Nothing was changed.' });
  }
});
