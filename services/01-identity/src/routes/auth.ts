import { Router } from 'express';
import { requireAuth } from '@frys/auth-middleware';

// Sign-in happens in the browser: the portals use MSAL (PKCE, no client secret)
// and send the Entra access token as a Bearer header. This service only reads it.
// The old server-side /login, /callback and /logout routes needed a client
// secret and trusted an unchecked redirect target, so they were removed.
export const authRouter = Router();

const authConfig = {
  tenantId: process.env.ENTRA_TENANT_ID!,
  clientId: process.env.ENTRA_CLIENT_ID!,
};

// GET /auth/me — return current user
authRouter.get('/me', requireAuth(authConfig), (req: any, res) => {
  const { oid, email, name, roles } = req.user;
  res.json({ id: oid, email, display_name: name, roles });
});
