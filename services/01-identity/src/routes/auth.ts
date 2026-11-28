import { Router } from 'express';
import { ConfidentialClientApplication } from '@azure/msal-node';
import { requireAuth } from '@frys/auth-middleware';

export const authRouter = Router();

const msalConfig = {
  auth: {
    clientId: process.env.ENTRA_CLIENT_ID!,
    authority: `https://login.microsoftonline.com/${process.env.ENTRA_TENANT_ID}`,
    clientSecret: process.env.ENTRA_CLIENT_SECRET!,
  },
};

const msalClient = new ConfidentialClientApplication(msalConfig);

const authConfig = {
  tenantId: process.env.ENTRA_TENANT_ID!,
  clientId: process.env.ENTRA_CLIENT_ID!,
};

// GET /auth/login — redirect to Entra ID
authRouter.get('/login', async (req, res) => {
  const redirectUri = (req.query.redirect_uri as string) ?? process.env.ALLOWED_REDIRECT_URIS?.split(',')[0];

  const authUrl = await msalClient.getAuthCodeUrl({
    scopes: ['openid', 'profile', 'email'],
    redirectUri: `${process.env.SERVICE_BASE_URL}/auth/callback`,
    state: redirectUri ?? '/',
  });

  res.redirect(authUrl);
});

// GET /auth/callback — exchange code for token, issue session JWT
authRouter.get('/callback', async (req, res) => {
  const { code, state } = req.query as { code: string; state: string };

  try {
    const result = await msalClient.acquireTokenByCode({
      code,
      scopes: ['openid', 'profile', 'email'],
      redirectUri: `${process.env.SERVICE_BASE_URL}/auth/callback`,
    });

    // Set the Entra ID token as a cookie (HttpOnly, Secure)
    res.cookie('auth_token', result.accessToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      maxAge: 3600 * 1000, // 1 hour
    });

    res.redirect(state ?? '/');
  } catch (err) {
    res.status(400).json({ code: 'AUTH_ERROR', message: 'Failed to exchange authorization code' });
  }
});

// GET /auth/me — return current user
authRouter.get('/me', requireAuth(authConfig), (req: any, res) => {
  const { oid, email, name, roles } = req.user;
  res.json({ id: oid, email, display_name: name, roles });
});

// POST /auth/logout
authRouter.post('/logout', (req, res) => {
  res.clearCookie('auth_token');
  res.status(204).send();
});
