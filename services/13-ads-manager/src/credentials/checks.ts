// "Check" for each channel: ONE read-only call (two for some) that proves the credential works, and a short answer made of
// non-secret facts only (granted scope names, visible account ids and names). The answer is built from a fixed list of fields,
// never by copying a platform response, so a token cannot ride along. Nothing here writes to a platform.
// UNVERIFIED against live platforms: all endpoints below follow each platform's public docs; no real call was made when this was written.
import { scrub } from '@frys/ads-core';
import { API_BASE as GOOGLE_API_BASE } from '../adapters/google/api.js';
import { GRAPH_ORIGIN, META_API_VERSION } from '../adapters/meta/constants.js';
import { PRODUCTION_BASE as X_BASE, SANDBOX_BASE as X_SANDBOX_BASE } from '../adapters/x/http.js';

export type CheckStatus = 'ok' | 'needs_auth' | 'error';
export interface CheckFact { label: string; items: string[] }
export interface CheckResult { status: CheckStatus; summary: string; facts: CheckFact[] }
export type Fetch = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{ status: number; json(): Promise<any> }>;
export type Creds = Record<string, string>;

const TIMEOUT_MS = 10_000;
const MAX_ITEMS = 25;

const ok = (summary: string, facts: CheckFact[] = []): CheckResult => ({ status: 'ok', summary, facts });
const needsAuth = (summary: string): CheckResult => ({ status: 'needs_auth', summary, facts: [] });
const bad = (summary: string): CheckResult => ({ status: 'error', summary: scrub(summary), facts: [] });
const text = (v: unknown, max = 80): string => scrub(String(v ?? '')).slice(0, max);
const list = (xs: unknown[]): string[] => xs.slice(0, MAX_ITEMS).map((x) => text(x));
const missing = (c: Creds, keys: string[]): string[] => keys.filter((k) => !c[k]);

async function call(fetchFn: Fetch, url: string, init: Parameters<Fetch>[1] = {}): Promise<{ status: number; body: any }> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const res = await fetchFn(url, { ...init, signal: ctl.signal });
    let body: any = null;
    try { body = await res.json(); } catch { /* no JSON body */ }
    return { status: res.status, body };
  } finally { clearTimeout(timer); }
}

const form = (o: Record<string, string>): string => new URLSearchParams(o).toString();
const FORM = { 'content-type': 'application/x-www-form-urlencoded' };

// ---- Meta (ads token and posting token): who the token is, what it may do, which ad accounts and Pages it can see.
async function checkMeta(c: Creds, fetchFn: Fetch, tokenKey: string, withPages: boolean): Promise<CheckResult> {
  const token = c[tokenKey];
  if (!token) return bad('No token stored yet.');
  const h = { authorization: `Bearer ${token}` };
  const base = `${GRAPH_ORIGIN}/${META_API_VERSION}`;
  const perms = await call(fetchFn, `${base}/me/permissions`, { headers: h });
  const code = perms.body?.error?.code;
  if (perms.status === 401 || code === 190 || code === 102) return needsAuth('Meta says the token is expired or revoked. Make a new token and store it.');
  if (perms.status >= 400 || perms.body?.error) return bad(`Meta did not accept the check (HTTP ${perms.status}).`);
  const rows: any[] = Array.isArray(perms.body?.data) ? perms.body.data : [];
  const granted = rows.filter((p) => p?.status === 'granted').map((p) => p.permission);
  const declined = rows.filter((p) => p?.status === 'declined').map((p) => p.permission);
  const facts: CheckFact[] = [{ label: 'Granted permissions', items: list(granted) }];
  if (declined.length) facts.push({ label: 'Declined permissions', items: list(declined) });
  const accts = await call(fetchFn, `${base}/me/adaccounts?fields=account_id,name&limit=${MAX_ITEMS}`, { headers: h });
  let visible: string[] = [];
  if (accts.status < 400 && Array.isArray(accts.body?.data)) {
    visible = accts.body.data.map((a: any) => `act_${text(a?.account_id, 30)}${a?.name ? ` (${text(a.name)})` : ''}`);
    facts.push({ label: 'Ad accounts this token can see', items: visible.length ? visible : ['none'] });
    if (c.ad_account_id) {
      const want = c.ad_account_id.replace(/^act_/, '');
      const seen = accts.body.data.some((a: any) => String(a?.account_id) === want);
      facts.push({ label: 'Stored ad account id is visible', items: [seen ? 'yes' : 'no'] });
    }
  } else facts.push({ label: 'Ad accounts this token can see', items: ['could not be read'] });
  if (withPages) {
    const pages = await call(fetchFn, `${base}/me/accounts?fields=id,name&limit=${MAX_ITEMS}`, { headers: h });
    if (pages.status < 400 && Array.isArray(pages.body?.data)) facts.push({ label: 'Pages this token can see', items: pages.body.data.map((p: any) => `${text(p?.name)} (${text(p?.id, 30)})`) });
  }
  return ok(`Token works. ${granted.length} permissions granted.`, facts);
}

// ---- Google OAuth refresh (Google Ads and YouTube): exchanging the refresh token proves client id, secret and refresh token.
async function googleAccessToken(c: Creds, fetchFn: Fetch): Promise<{ result?: CheckResult; token?: string; scope?: string }> {
  const gone = missing(c, ['client_id', 'client_secret', 'refresh_token']);
  if (gone.length) return { result: bad(`Missing: ${gone.join(', ')}.`) };
  const r = await call(fetchFn, 'https://oauth2.googleapis.com/token', { method: 'POST', headers: FORM, body: form({ grant_type: 'refresh_token', client_id: c.client_id, client_secret: c.client_secret, refresh_token: c.refresh_token }) });
  const err = r.body?.error;
  if (err === 'invalid_grant') return { result: needsAuth('Google says the refresh token is expired or revoked. Run the consent step again and store the new token.') };
  if (err === 'invalid_client' || err === 'unauthorized_client') return { result: bad('Google does not accept the client id or client secret.') };
  if (r.status >= 400 || !r.body?.access_token) return { result: bad(`Google did not accept the check (HTTP ${r.status}).`) };
  return { token: String(r.body.access_token), scope: typeof r.body.scope === 'string' ? r.body.scope : '' };
}

async function checkGoogleAds(c: Creds, fetchFn: Fetch): Promise<CheckResult> {
  const t = await googleAccessToken(c, fetchFn);
  if (t.result) return t.result;
  const facts: CheckFact[] = [{ label: 'Scopes on the token', items: list((t.scope ?? '').split(/\s+/).filter(Boolean)) }];
  const h: Record<string, string> = { authorization: `Bearer ${t.token}` };
  if (c.developer_token) h['developer-token'] = c.developer_token;
  const r = await call(fetchFn, `${GOOGLE_API_BASE}/customers:listAccessibleCustomers`, { headers: h });
  if (r.status < 400 && Array.isArray(r.body?.resourceNames)) {
    const ids = r.body.resourceNames.map((n: unknown) => text(n, 40).replace('customers/', ''));
    facts.push({ label: 'Google Ads customers this sign-in can reach', items: ids.length ? list(ids) : ['none'] });
    if (c.customer_id) facts.push({ label: 'Stored customer id is reachable', items: [ids.includes(c.customer_id.replace(/-/g, '')) ? 'yes' : 'no (it may be reached through the manager account)'] });
  } else facts.push({ label: 'Google Ads customers this sign-in can reach', items: [`could not be read (HTTP ${r.status})`] });
  return ok('Refresh token works.', facts);
}

async function checkYoutube(c: Creds, fetchFn: Fetch): Promise<CheckResult> {
  const t = await googleAccessToken(c, fetchFn);
  if (t.result) return t.result;
  const scopes = (t.scope ?? '').split(/\s+/).filter(Boolean);
  const facts: CheckFact[] = [{ label: 'Scopes on the token', items: list(scopes) }];
  if (!scopes.some((s) => s.endsWith('/yt-analytics.readonly'))) return { status: 'error', summary: 'Refresh token works, but it lacks the yt-analytics.readonly scope.', facts };
  return ok('Refresh token works and has the read-only analytics scope.', facts);
}

// ---- TikTok: list the advertisers this token may use.
async function checkTikTok(c: Creds, fetchFn: Fetch): Promise<CheckResult> {
  const gone = missing(c, ['app_id', 'secret', 'access_token']);
  if (gone.length) return bad(`Missing: ${gone.join(', ')}.`);
  // shortcut (review L5): the app secret is in the query string because that is the documented shape of this GET as far as we know
  // (UNVERIFIED: TikTok's docs could not be read here, so a POST body was not tried). The URL is never logged or stored here, but
  // TikTok's own access logs may keep it. Move the secret to a body only after a live test shows the endpoint accepts it.
  const url = `https://business-api.tiktok.com/open_api/v1.3/oauth2/advertiser/get/?${form({ app_id: c.app_id, secret: c.secret })}`;
  const r = await call(fetchFn, url, { headers: { 'access-token': c.access_token } });
  const code = Number(r.body?.code);
  if (r.status === 401 || code === 40104 || code === 40105 || code === 40100) return needsAuth('TikTok says the access token is invalid or expired. Authorize again and store the new token.');
  if (r.status >= 400 || code !== 0) return bad(`TikTok did not accept the check (HTTP ${r.status}, code ${Number.isFinite(code) ? code : 'none'}).`);
  const rows: any[] = Array.isArray(r.body?.data?.list) ? r.body.data.list : [];
  const ids = rows.map((a) => `${text(a?.advertiser_id, 30)}${a?.advertiser_name ? ` (${text(a.advertiser_name)})` : ''}`);
  const facts: CheckFact[] = [{ label: 'Advertisers this token can use', items: ids.length ? list(ids) : ['none'] }];
  if (c.advertiser_id) facts.push({ label: 'Stored advertiser id is authorized', items: [rows.some((a) => String(a?.advertiser_id) === c.advertiser_id) ? 'yes' : 'no'] });
  return ok('Access token works.', facts);
}

// ---- X Ads (OAuth 2.0): GET of the accounts list with the stored access token. A Check never refreshes: a refresh rotates the
// single-use refresh token, and only the adapter saves that safely. An expired access token is therefore not an error here.
async function checkX(c: Creds, fetchFn: Fetch, sandbox: boolean): Promise<CheckResult> {
  const gone = missing(c, ['client_id', 'refresh_token']);
  if (gone.length) return bad(`Missing: ${gone.join(', ')}. Press Connect X.`);
  if (!c.access_token || !(Number(c.expires_at) - 60_000 > Date.now())) {
    return ok('Connected. The access token is renewed by itself when ads run, so there is nothing to test now.', [{ label: 'Refresh token stored', items: ['yes'] }]);
  }
  const base = sandbox ? X_SANDBOX_BASE : X_BASE;
  const r = await call(fetchFn, `${base}/accounts`, { headers: { authorization: `Bearer ${c.access_token}` } });
  if (r.status === 401) return needsAuth('X says the access token is invalid or revoked. Press Connect X again.');
  if (r.status >= 400) return bad(`X did not accept the check (HTTP ${r.status}).`);
  const rows: any[] = Array.isArray(r.body?.data) ? r.body.data : [];
  const facts: CheckFact[] = [{ label: 'Ad accounts this token can use', items: rows.length ? list(rows.map((a) => `${text(a?.id, 30)}${a?.name ? ` (${text(a.name)})` : ''}`)) : ['none'] }];
  if (c.account_id) facts.push({ label: 'Stored ad account id is visible', items: [rows.some((a) => String(a?.id) === c.account_id) ? 'yes' : 'no'] });
  return ok('Sign-in works.', facts);
}

// ---- Amazon Ads: exchange the refresh token, then list profiles (North America endpoint).
async function checkAmazon(c: Creds, fetchFn: Fetch): Promise<CheckResult> {
  const gone = missing(c, ['client_id', 'client_secret', 'refresh_token']);
  if (gone.length) return bad(`Missing: ${gone.join(', ')}.`);
  const t = await call(fetchFn, 'https://api.amazon.com/auth/o2/token', { method: 'POST', headers: FORM, body: form({ grant_type: 'refresh_token', client_id: c.client_id, client_secret: c.client_secret, refresh_token: c.refresh_token }) });
  if (t.body?.error === 'invalid_grant') return needsAuth('Amazon says the refresh token is expired or revoked. Authorize again and store the new token.');
  if (t.status >= 400 || !t.body?.access_token) return bad(`Amazon did not accept the check (HTTP ${t.status}).`);
  const p = await call(fetchFn, 'https://advertising-api.amazon.com/v2/profiles', { headers: { authorization: `Bearer ${t.body.access_token}`, 'amazon-advertising-api-clientid': c.client_id } });
  if (p.status === 401) return needsAuth('Amazon Ads does not accept this sign-in. Authorize again.');
  if (p.status >= 400 || !Array.isArray(p.body)) return bad(`Amazon Ads did not accept the check (HTTP ${p.status}).`);
  const ids = p.body.map((x: any) => `${text(x?.profileId, 30)}${x?.accountInfo?.name ? ` (${text(x.accountInfo.name)})` : ''}`);
  const facts: CheckFact[] = [{ label: 'Profiles this token can see', items: ids.length ? list(ids) : ['none'] }];
  if (c.profile_id) facts.push({ label: 'Stored profile id is visible', items: [p.body.some((x: any) => String(x?.profileId) === c.profile_id) ? 'yes' : 'no'] });
  return ok('Refresh token works.', facts);
}

/** Runs the read-only check for one channel. Never throws a platform message: a network failure is a plain "error" answer. */
export async function runCheck(channelId: string, creds: Creds, fetchFn: Fetch): Promise<CheckResult> {
  try {
    switch (channelId) {
      case 'meta_ads': return await checkMeta(creds, fetchFn, 'system_user_token', false);
      case 'meta_publisher': return await checkMeta(creds, fetchFn, 'token', true);
      case 'google_ads': return await checkGoogleAds(creds, fetchFn);
      case 'youtube_oauth': return await checkYoutube(creds, fetchFn);
      case 'tiktok_ads': return await checkTikTok(creds, fetchFn);
      case 'x_ads': return await checkX(creds, fetchFn, false);
      case 'x_sandbox': return await checkX(creds, fetchFn, true);
      case 'amazon_ads': return await checkAmazon(creds, fetchFn);
      default: return bad('No check for this channel.');
    }
  } catch {
    return bad('The platform could not be reached. Try again in a minute.');
  }
}
