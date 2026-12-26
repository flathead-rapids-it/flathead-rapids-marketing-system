// OAuth 2.0 authorization-code grant for a platform credential, driven from Settings > Credentials. One flow, one provider table (PROVIDERS).
//   POST /credentials/:provider/authorize   admin only. Answers {data:{url}}: the platform's consent URL. Nothing else.
//   GET  /credentials/:provider/callback    PUBLIC (the browser arrives from the platform with no Authorization header). Checks `state`,
//                                           trades `code` for tokens, stores ONLY the token the adapter needs, redirects to the portal.
// Amazon (Login with Amazon), TikTok, Google (Ads + YouTube upload) and X (OAuth 2.0 with PKCE) are wired.
// Rules: the redirect URI, the hosts and the portal address come from config, never from the request. The code, the tokens, the
// client secret and the state are never logged, never put in an audit row and never returned. State: random, signed (HMAC with the
// client secret, a key the web API role cannot read), kept in ad_oauth_state, bound to the admin, 10 minutes, single use.
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import express from 'express';
import { note } from '../executor/plans.js';
import { HttpError, adminOnly, caller, needDb, rememberCaller, route } from '../routes/common.js';
import type { CredentialsDeps, SecretStore } from '../routes/credentials.js';
import type { Fetch } from './checks.js';

export type Region = 'na' | 'eu' | 'fe';
export interface GrantConfig {
  /** The one return URL registered with the platform: <API base>/ads/v1/credentials/<provider>/callback. Fixed by Terraform. */
  redirectUri: string;
  region: Region;
  /** Where the browser goes after a good grant (no trailing slash). Fixed by Terraform. */
  portalUrl: string;
}

/** What differs per platform. Add one entry to PROVIDERS (and its env in Terraform) to reuse the flow; the routes, state store and tests stay. */
export interface GrantProvider {
  /** The route segment: /credentials/<id>/authorize and /credentials/<id>/callback. */
  id: string;
  /** The catalog channel whose secret receives the token. */
  channel: string;
  authorizeUrl: Record<Region, string>;
  tokenUrl: Record<Region, string>;
  scope: string;
  /** Keys of the stored secret JSON: the app's client id and secret (read), and where the refresh token goes (written, alone). */
  clientIdKey: string;
  clientSecretKey: string;
  tokenKey: string;
  /** Environment variable names Terraform sets for this provider. */
  env: { redirectUri: string; region: string };
  /** Only for platforms that differ from the standard code flow. Each defaults to the standard (Amazon) behaviour. */
  /** Query parameters of the consent URL. Default: client_id, scope, response_type=code, redirect_uri, state. */
  authorizeParams?: (a: { clientId: string; redirectUri: string; state: string; scope: string }) => Record<string, string>;
  /** Name of the query parameter that carries the code on the way back. Default `code`. */
  codeParam?: string;
  /** The token request. Default: a form body with grant_type, code, redirect_uri, client_id, client_secret. */
  tokenRequest?: (a: { code: string; clientId: string; clientSecret: string; redirectUri: string; codeVerifier?: string }) => { headers: Record<string, string>; body: string };
  /** Picks the token to store out of the platform's JSON answer. Default: `refresh_token`. */
  readToken?: (body: any) => unknown;
  /** PKCE (S256). The verifier is never stored: it is derived from the signed state with the client secret, so the callback can rebuild it. */
  pkce?: boolean;
  /** More keys to store next to `tokenKey`, from the platform's answer (X: the access token and when it ends). Each value must be a short string. */
  extraStore?: (body: any, nowMs: number) => Record<string, string>;
}

// Docs (read 2026-12-26): https://d3a0d0y2hgofx6.cloudfront.net/en-us/guides/get-started/create-authorization-grant.md and .../authorization-grants.md
export const AMAZON: GrantProvider = {
  id: 'amazon', channel: 'amazon_ads', scope: 'advertising::campaign_management',
  authorizeUrl: { na: 'https://www.amazon.com/ap/oa', eu: 'https://eu.account.amazon.com/ap/oa', fe: 'https://apac.account.amazon.com/ap/oa' },
  tokenUrl: { na: 'https://api.amazon.com/auth/o2/token', eu: 'https://api.amazon.co.uk/auth/o2/token', fe: 'https://api.amazon.co.jp/auth/o2/token' },
  clientIdKey: 'client_id', clientSecretKey: 'client_secret', tokenKey: 'refresh_token',
  env: { redirectUri: 'AMAZON_REDIRECT_URI', region: 'AMAZON_LWA_REGION' },
};
// TikTok Marketing API. Docs are client-rendered and could not be fetched; the shapes below come from search excerpts and are UNVERIFIED (see ads-tiktok-grant-handover.md).
// The consent page is the app's "Advertiser authorization URL"; TikTok sends the browser to the redirect URL set on the app with `auth_code` (valid 1 hour, once) and `state`.
export const TIKTOK: GrantProvider = {
  id: 'tiktok', channel: 'tiktok_ads', scope: '',
  authorizeUrl: { na: 'https://business-api.tiktok.com/portal/auth', eu: 'https://business-api.tiktok.com/portal/auth', fe: 'https://business-api.tiktok.com/portal/auth' },
  tokenUrl: { na: 'https://business-api.tiktok.com/open_api/v1.3/oauth2/access_token/', eu: 'https://business-api.tiktok.com/open_api/v1.3/oauth2/access_token/', fe: 'https://business-api.tiktok.com/open_api/v1.3/oauth2/access_token/' },
  clientIdKey: 'app_id', clientSecretKey: 'secret', tokenKey: 'access_token',
  env: { redirectUri: 'TIKTOK_REDIRECT_URI', region: 'TIKTOK_REGION' },
  authorizeParams: (a) => ({ app_id: a.clientId, state: a.state, redirect_uri: a.redirectUri }),
  codeParam: 'auth_code',
  tokenRequest: (a) => ({ headers: { 'content-type': 'application/json' }, body: JSON.stringify({ app_id: a.clientId, secret: a.clientSecret, auth_code: a.code }) }),
  readToken: (b) => (b?.code === 0 ? b?.data?.access_token : undefined),
};
// Google. Docs (read 2026-12-26): https://developers.google.com/identity/protocols/oauth2/web-server (access_type=offline, prompt=consent, one token endpoint),
// https://developers.google.com/youtube/v3/docs/videos/insert (youtube.upload allowed), .../videos/update (needs youtube or youtube.force-ssl, NOT youtube.upload).
const GOOGLE_AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN = 'https://oauth2.googleapis.com/token';
const GOOGLE_ADS_SCOPE = 'https://www.googleapis.com/auth/adwords';
export const GOOGLE: GrantProvider = {
  id: 'google', channel: 'google_ads', scope: `${GOOGLE_ADS_SCOPE} https://www.googleapis.com/auth/youtube.upload`,
  authorizeUrl: { na: GOOGLE_AUTH, eu: GOOGLE_AUTH, fe: GOOGLE_AUTH },
  tokenUrl: { na: GOOGLE_TOKEN, eu: GOOGLE_TOKEN, fe: GOOGLE_TOKEN },
  clientIdKey: 'client_id', clientSecretKey: 'client_secret', tokenKey: 'refresh_token',
  env: { redirectUri: 'GOOGLE_REDIRECT_URI', region: 'GOOGLE_OAUTH_REGION' }, // the region setting has no meaning for Google
  authorizeParams: (a) => ({ access_type: 'offline', prompt: 'consent', client_id: a.clientId, scope: a.scope, response_type: 'code', redirect_uri: a.redirectUri, state: a.state }),
  // The user may untick a box: if Google lists the granted scopes and Google Ads is missing, store nothing.
  readToken: (b) => (typeof b?.scope === 'string' && !b.scope.split(' ').includes(GOOGLE_ADS_SCOPE) ? undefined : b?.refresh_token),
};
// X (Ads API, OAuth 2.0 user context). Docs read 2026-12-26: https://docs.x.com/fundamentals/authentication/oauth-2-0/user-access-token
// Consent: https://x.com/i/oauth2/authorize with PKCE. Token: POST https://api.x.com/2/oauth2/token, form body, Basic auth for a confidential client.
// The code must be traded within 30 seconds. `offline.access` is needed to get a refresh token. The Ads scope names ads.read/ads.write come from the
// Ads API page; whether they appear on the consent screen for a new app is UNVERIFIED (see ads-x-oauth2-handover.md).
export const X: GrantProvider = {
  id: 'x', channel: 'x_ads', scope: 'ads.read ads.write media.write tweet.read users.read offline.access',
  authorizeUrl: { na: 'https://x.com/i/oauth2/authorize', eu: 'https://x.com/i/oauth2/authorize', fe: 'https://x.com/i/oauth2/authorize' },
  tokenUrl: { na: 'https://api.x.com/2/oauth2/token', eu: 'https://api.x.com/2/oauth2/token', fe: 'https://api.x.com/2/oauth2/token' },
  clientIdKey: 'client_id', clientSecretKey: 'client_secret', tokenKey: 'refresh_token',
  env: { redirectUri: 'X_REDIRECT_URI', region: 'X_REGION' },
  pkce: true,
  tokenRequest: (a) => ({
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json', authorization: `Basic ${Buffer.from(`${a.clientId}:${a.clientSecret}`).toString('base64')}` },
    body: new URLSearchParams({ grant_type: 'authorization_code', code: a.code, redirect_uri: a.redirectUri, code_verifier: a.codeVerifier ?? '' }).toString(),
  }),
  extraStore: (b, now): Record<string, string> => {
    const at = b?.access_token;
    const sec = Number(b?.expires_in);
    return typeof at === 'string' && at && at.length <= 4096 && !/[\u0000-\u001f\u007f]/.test(at) ? { access_token: at, expires_at: String(now + (Number.isFinite(sec) && sec > 0 ? sec : 7200) * 1000) } : {};
  },
};
/** Wired: Amazon, TikTok, Google, X. */
export const PROVIDERS: Record<string, GrantProvider> = { [AMAZON.id]: AMAZON, [TIKTOK.id]: TIKTOK, [GOOGLE.id]: GOOGLE, [X.id]: X };

const STATE_TTL_MS = 10 * 60_000;
const TIMEOUT_MS = 10_000;

/** Reads the settings Terraform sets, per provider. A provider with no https redirect URI is left out: its routes answer 503. */
export function grantConfigs(env: NodeJS.ProcessEnv): Record<string, GrantConfig> {
  const out: Record<string, GrantConfig> = {};
  for (const p of Object.values(PROVIDERS)) {
    const redirectUri = env[p.env.redirectUri]?.trim();
    const region = (env[p.env.region]?.trim() || 'na') as Region;
    if (!redirectUri || !/^https:\/\//.test(redirectUri) || !(region in p.authorizeUrl)) continue;
    out[p.id] = { redirectUri, region, portalUrl: (env.PORTAL_URL?.trim() || 'https://marketing.flatheadrapids.com').replace(/\/+$/, '') };
  }
  return out;
}

const sha = (s: string): string => createHash('sha256').update(s).digest('hex');
const sign = (secret: string, provider: string, nonce: string, exp: number, user: string): string => createHmac('sha256', secret).update(`${provider}.${nonce}.${exp}.${user}`).digest('base64url');
/** PKCE verifier: 43 URL-safe characters that only this server can rebuild (it needs the client secret and the signed state). */
const verifierOf = (secret: string, state: string): string => createHmac('sha256', secret).update(`pkce.${state}`).digest('base64url');
const challengeOf = (verifier: string): string => createHash('sha256').update(verifier).digest('base64url');
const same = (a: string, b: string): boolean => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };
const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
/** A short platform error code (access_denied, invalid_grant). Anything else is dropped, so free text never reaches a page or a row. */
const codeOf = (v: unknown): string => (typeof v === 'string' && /^[a-z_]{1,40}$/.test(v) ? v : 'unknown');

export interface GrantHelpers {
  store(): SecretStore;
  secretName(channel: string): string;
  parse(channel: string, raw: string | null): { values: Record<string, string>; malformed: boolean };
  now(): Date;
}

export function mountOAuthGrant(r: express.Router, deps: CredentialsDeps, auth: express.RequestHandler, h: GrantHelpers): void {
  const doFetch: Fetch = deps.fetch ?? ((url, init) => (globalThis.fetch as any)(url, init));
  const provider = (req: any): { p: GrantProvider; c: GrantConfig } => {
    const p = Object.hasOwn(PROVIDERS, String(req.params.provider)) ? PROVIDERS[String(req.params.provider)] : undefined;
    if (!p) throw new HttpError(404, 'NOT_FOUND', 'No such sign-in');
    const c = deps.grants?.[p.id];
    if (!c) throw new HttpError(503, 'NOT_CONFIGURED', 'This sign-in is not set up on the server yet');
    return { p, c };
  };
  const actor = (id: string) => ({ actor: id, actor_type: 'user' as const });
  /** The client id and secret, or why they are not usable. */
  async function appKeys(p: GrantProvider) {
    const s = h.store();
    const name = h.secretName(p.channel);
    const cur = (await s.describe(name)).hasValue ? h.parse(p.channel, await s.read(name)) : { values: {} as Record<string, string>, malformed: false };
    return { s, name, malformed: cur.malformed, id: cur.values[p.clientIdKey], secret: cur.values[p.clientSecretKey] };
  }

  r.post('/credentials/:provider/authorize', auth, adminOnly, route(async (req, res) => {
    const db = needDb(deps);
    const { p, c } = provider(req);
    const k = await appKeys(p);
    if (k.malformed) throw new HttpError(409, 'WRONG_STATE', 'The stored value is not the expected JSON. Replace it from your own terminal (see the handover doc).');
    if (!k.id || !k.secret) throw new HttpError(409, 'WRONG_STATE', 'Store the client id and client secret first.');
    const who = caller(req);
    await rememberCaller(db, who);
    const nonce = randomBytes(24).toString('base64url');
    const exp = Math.floor((h.now().getTime() + STATE_TTL_MS) / 1000);
    const state = `${nonce}.${exp}.${sign(k.secret, p.id, nonce, exp, who.id)}`;
    await db.query('INSERT INTO ad_oauth_state (key, channel, user_id, expires_at) VALUES ($1, $2, $3, $4)', [`i:${sha(state)}`, p.channel, who.id, new Date(exp * 1000).toISOString()]);
    await note(db, actor(who.id), 'oauth_grant_started', undefined, { channel: p.channel, provider: p.id });
    const url = new URL(p.authorizeUrl[c.region]);
    const params = p.authorizeParams?.({ clientId: k.id, redirectUri: c.redirectUri, state, scope: p.scope }) ?? { client_id: k.id, scope: p.scope, response_type: 'code', redirect_uri: c.redirectUri, state };
    for (const [key, v] of Object.entries(params)) url.searchParams.set(key, v);
    if (p.pkce) { url.searchParams.set('code_challenge', challengeOf(verifierOf(k.secret, state))); url.searchParams.set('code_challenge_method', 'S256'); }
    res.json({ data: { url: url.toString() } });
  }));

  // ---- The browser comes back from the platform. No sign-in is possible here, so `state` is the only proof; it is checked first.
  const page = (res: express.Response, status: number, title: string, text: string, p?: GrantProvider) => {
    res.status(status);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer'); // the URL may hold the code
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const base = (p && deps.grants?.[p.id]?.portalUrl) || 'https://marketing.flatheadrapids.com';
    const link = `<p><a href="${esc(`${base}/settings/credentials/${p ? `?open=${p.channel}` : ''}`)}">Back to Settings &gt; Credentials</a></p>`;
    res.type('html').send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><style>body{font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:2rem auto;padding:0 1rem}a{display:inline-block;padding:.75rem 0}</style></head><body><h1>${esc(title)}</h1><p>${esc(text)}</p>${link}</body></html>`);
  };
  const stale = 'This link is not valid, has expired or was already used. Go back to Settings > Credentials and start again.';

  r.get('/credentials/:provider/callback', route(async (req, res) => {
    const { p, c } = provider(req);
    const db = needDb(deps);
    const q = req.query ?? {};
    const state = typeof q.state === 'string' ? q.state : '';
    if (!state || state.length > 300) return page(res, 400, 'Link not valid', stale, p);
    const row = (await db.query('SELECT user_id, channel, expires_at FROM ad_oauth_state WHERE key = $1', [`i:${sha(state)}`])).rows[0];
    if (!row || row.channel !== p.channel || new Date(row.expires_at).getTime() <= h.now().getTime()) return page(res, 400, 'Link not valid', stale, p);
    const user = String(row.user_id);
    const k = await appKeys(p);
    // The signature proves the server made this state, for this provider and this admin. Without the client secret nothing can be checked: stop.
    const [nonce, expText, mac] = state.split('.');
    if (k.malformed || !k.id || !k.secret || !nonce || !mac || !/^\d+$/.test(expText ?? '') || !same(sign(k.secret, p.id, nonce, Number(expText), user), mac)) {
      return page(res, 400, 'Link not valid', stale, p);
    }
    // Consume it: the second insert of the same key does nothing, so a replay (or a race) gets no further.
    const used = await db.query('INSERT INTO ad_oauth_state (key, channel, user_id, expires_at) VALUES ($1, $2, $3, $4) ON CONFLICT (key) DO NOTHING RETURNING key', [`u:${sha(state)}`, p.channel, user, new Date(row.expires_at).toISOString()]);
    if (!used.rows.length) return page(res, 400, 'Link not valid', stale, p);

    const fail = (reason: string, extra: Record<string, unknown> = {}) => note(db, actor(user), 'oauth_grant_failed', undefined, { channel: p.channel, provider: p.id, reason, ...extra });
    if (q.error !== undefined) {
      const why = codeOf(q.error);
      await note(db, actor(user), 'oauth_grant_denied', undefined, { channel: p.channel, provider: p.id, error: why });
      return page(res, 400, 'Access was not given', `The platform answered “${why}”. Nothing was stored. You can try again from Settings > Credentials.`, p);
    }
    const rawCode = q[p.codeParam ?? 'code'];
    const code = typeof rawCode === 'string' ? rawCode : '';
    if (!code || code.length > 2048) {
      await fail('no_code');
      return page(res, 400, 'No code was sent', 'Nothing was stored. Try again from Settings > Credentials.', p);
    }

    // Trade the code for tokens, server side, with the client secret. Only the refresh token is kept.
    let token = '';
    let extra: Record<string, string> = {};
    let httpStatus = 0;
    let errCode = 'unknown';
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
    try {
      const resp = await doFetch(p.tokenUrl[c.region], {
        method: 'POST', signal: ctl.signal,
        ...(p.tokenRequest?.({ code, clientId: k.id, clientSecret: k.secret, redirectUri: c.redirectUri, codeVerifier: p.pkce ? verifierOf(k.secret, state) : undefined }) ?? {
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: c.redirectUri, client_id: k.id, client_secret: k.secret }).toString(),
        }),
      });
      httpStatus = resp.status;
      let body: any = null;
      try { body = await resp.json(); } catch { /* no JSON */ }
      const got = (p.readToken ?? ((b: any) => b?.refresh_token))(body);
      if (resp.status === 200 && typeof got === 'string' && got) { token = got; extra = p.extraStore?.(body, h.now().getTime()) ?? {}; }
      else errCode = codeOf(body?.error);
    } catch { errCode = 'network'; } finally { clearTimeout(timer); }
    if (!token || token.length > 4096 || /[\u0000-\u001f\u007f]/.test(token)) {
      await fail('exchange', { http: httpStatus, error: errCode });
      return page(res, 502, 'The platform did not accept the code', 'Nothing was stored. Codes work once and are short lived. Try again from Settings > Credentials.', p);
    }

    // Keep every other key: read the secret again right before the write.
    const fresh = h.parse(p.channel, await k.s.read(k.name));
    if (fresh.malformed) {
      await fail('stored_value_damaged');
      return page(res, 409, 'Could not store the token', 'The stored value is not the expected JSON. Nothing was changed.', p);
    }
    // Same audit rows as a field write, so the card shows who changed it and the status goes back to “Not checked”.
    await note(db, actor(user), 'credential_write', undefined, { channel: p.channel, field: p.tokenKey, via: `${p.id}_grant` });
    try { await k.s.write(k.name, JSON.stringify({ ...fresh.values, ...extra, [p.tokenKey]: token })); } catch {
      console.error('oauth grant: secret write failed'); // no detail: an SDK message may name the secret
      await note(db, actor(user), 'credential_write_failed', undefined, { channel: p.channel, field: p.tokenKey, via: `${p.id}_grant` }).catch(() => undefined);
      return page(res, 502, 'Could not store the token', 'Secrets Manager did not accept the change. Try again from Settings > Credentials.', p);
    }
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.redirect(302, `${c.portalUrl}/settings/credentials/?open=${p.channel}&connected=${p.id}`);
  }));
}
