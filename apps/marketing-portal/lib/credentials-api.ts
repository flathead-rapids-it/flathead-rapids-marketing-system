// Settings > Credentials client: types, the calls to /ads/v1/credentials and the sample-data client.
// Pure, so it tests in node. The server never returns a secret value; neither does anything here.
// Sample data unless the build sets NEXT_PUBLIC_ADS_API=live (the same switch as the Ads pages), so the page works without AWS.
import type { Api } from './api';

const P = '/ads/v1/credentials';
const enc = encodeURIComponent;

export const CREDENTIALS_LIVE = process.env.NEXT_PUBLIC_ADS_API === 'live';

export type CredStatus = 'ok' | 'needs_auth' | 'unchecked';
export interface CredField { key: string; label: string; kind: 'secret' | 'id'; required: boolean; help: string; present: boolean }
export interface CredChannel {
  id: string;
  label: string;
  group: 'ads' | 'publisher';
  help: string;
  secret_name: string;
  /** Every required field is stored. */
  set: boolean;
  /** The stored value is not the expected JSON (fix it from a terminal). */
  malformed: boolean;
  fields: CredField[];
  changed_at: string | null;
  changed_by: { id: string; name: string } | null;
  status: CredStatus;
  last_check: { at: string; summary: string } | null;
  /** Only a channel with a platform sign-in (OAuth grant): the return URL to register with the platform. Null when the server is not set up for it. */
  grant?: { provider: string; redirect_uri: string; region: string } | null;
}
export interface CheckFact { label: string; items: string[] }
export interface CheckResult { status: 'ok' | 'needs_auth' | 'error'; summary: string; facts: CheckFact[] }

export interface CredentialsClient {
  list(): Promise<CredChannel[]>;
  /** Write-only. The answer is the channel's metadata, never the value. */
  setField(channel: string, field: string, value: string): Promise<CredChannel>;
  check(channel: string): Promise<{ result: CheckResult; credential: CredChannel }>;
  /** Starts a platform sign-in. The answer is the platform's consent URL (no token); the page then goes there. */
  startGrant(provider: string): Promise<string>;
}

export function liveCredentialsClient(api: Pick<Api, 'request'>): CredentialsClient {
  const r = api.request;
  return {
    list: async () => (await r<{ data: CredChannel[] }>('GET', P)).data,
    setField: async (c, f, value) => (await r<{ data: CredChannel }>('PUT', `${P}/${enc(c)}/fields/${enc(f)}`, { value })).data,
    check: async (c) => (await r<{ data: { result: CheckResult; credential: CredChannel } }>('POST', `${P}/${enc(c)}/check`, {})).data,
    startGrant: async (p) => (await r<{ data: { url: string } }>('POST', `${P}/${enc(p)}/authorize`, {})).data.url,
  };
}

const F = (key: string, label: string, kind: 'secret' | 'id', required: boolean, help: string): CredField => ({ key, label, kind, required, help, present: false });
const X = [
  F('consumer_key', 'API key (consumer key)', 'secret', true, 'X developer console, your app, Keys and tokens.'),
  F('consumer_secret', 'API key secret', 'secret', true, 'Shown once when the key is made.'),
  F('access_token', 'Access token', 'secret', true, 'For a user who has access to the ad account.'),
  F('access_secret', 'Access token secret', 'secret', true, 'Comes with the access token.'),
  F('account_id', 'Ad account id', 'id', true, 'The X Ads account id.'),
  F('funding_instrument_id', 'Funding instrument id', 'id', true, 'The payment method on the ad account.'),
];
const ch = (id: string, label: string, group: 'ads' | 'publisher', help: string, fields: CredField[], secret: string): CredChannel =>
  ({ id, label, group, help, secret_name: secret, set: false, malformed: false, fields, changed_at: null, changed_by: null, status: 'unchecked', last_check: null });

/** The fixture starting state: one working channel, one expired, the rest empty. Mirrors the server catalog. */
export function fixtureChannels(): CredChannel[] {
  const list = [
    ch('meta_ads', 'Meta ads (Facebook, Instagram)', 'ads', 'Used to create and manage paid ads.', [F('system_user_token', 'System user token', 'secret', true, 'Business Settings, System users, Generate token. Needs ads_management and ads_read.'), F('ad_account_id', 'Ad account id', 'id', false, 'act_ followed by digits.')], 'frys-staging/ads/meta'),
    ch('google_ads', 'Google Ads and YouTube', 'ads', 'OAuth client plus a refresh token.', [F('client_id', 'OAuth client id', 'id', true, 'Google Cloud console, Credentials.'), F('client_secret', 'OAuth client secret', 'secret', true, 'Same page as the client id.'), F('refresh_token', 'Refresh token', 'secret', true, 'From the consent step.'), F('customer_id', 'Customer id', 'id', true, 'The 10-digit customer id.'), F('login_customer_id', 'Manager (MCC) id', 'id', false, 'Only if reached through a manager account.'), F('developer_token', 'Developer token', 'secret', false, 'Not used today.')], 'frys-staging/ads/google'),
    ch('tiktok_ads', 'TikTok ads', 'ads', 'TikTok Business API app and access token.', [F('app_id', 'App id', 'id', true, 'TikTok developer portal.'), F('secret', 'App secret', 'secret', true, 'Same page as the app id.'), F('access_token', 'Access token', 'secret', true, 'Made from the auth_code (lasts one hour, works once).'), F('advertiser_id', 'Advertiser id', 'id', true, 'The TikTok Ads account id.')], 'frys-staging/ads/tiktok'),
    ch('x_ads', 'X ads', 'ads', 'X Ads API keys and a user access token.', X.map((f) => ({ ...f })), 'frys-staging/ads/x'),
    ch('x_sandbox', 'X ads (sandbox, test only)', 'ads', 'Same shape as X ads, with the sandbox keys.', X.map((f) => ({ ...f })), 'frys-staging/ads/x-sandbox'),
    ch('amazon_ads', 'Amazon ads', 'ads', 'Only needed if Amazon ads are turned on.', [F('client_id', 'Login with Amazon client id', 'id', true, 'Login with Amazon console.'), F('client_secret', 'Login with Amazon client secret', 'secret', true, 'Same page.'), F('refresh_token', 'Refresh token', 'secret', true, 'From the Amazon Ads authorization.'), F('profile_id', 'Profile id', 'id', true, 'The Amazon Ads profile id.')], 'frys-staging/ads/amazon'),
    ch('meta_publisher', 'Meta posting (Facebook Page, Instagram)', 'publisher', 'The token the Channel Publisher uses for organic posts.', [F('token', 'System user token', 'secret', true, 'Business Settings, System users, Generate token.')], 'frys-staging/channels/meta-system-user-token'),
    ch('youtube_oauth', 'YouTube analytics (read only)', 'publisher', 'Read-only OAuth for the measurement collector.', [F('client_id', 'OAuth client id', 'id', true, 'Google Cloud console.'), F('client_secret', 'OAuth client secret', 'secret', true, 'Same page.'), F('refresh_token', 'Refresh token', 'secret', true, 'From a consent step with the yt-analytics.readonly scope.')], 'frys-staging/channels/youtube-oauth'),
  ];
  const mark = (c: CredChannel, status: CredStatus, at: string) => {
    c.fields.forEach((f) => { f.present = f.required || f.key === 'ad_account_id'; });
    c.set = true; c.status = status; c.changed_at = at; c.changed_by = { id: 'sample-admin', name: 'Sample Admin' };
    c.last_check = { at, summary: status === 'ok' ? 'Token works.' : 'The token is expired or revoked. Make a new one and store it.' };
  };
  mark(list[6], 'ok', '2026-11-29T18:00:00.000Z');
  mark(list[0], 'needs_auth', '2026-12-20T15:30:00.000Z');
  return list;
}

/** Sample-data client: keeps state in memory, never makes a network call. A Check answers from canned facts. */
export function createFixtureCredentials(who = { id: 'sample-admin', name: 'Sample Admin' }, now: () => Date = () => new Date()): CredentialsClient {
  const rows = fixtureChannels();
  const get = (id: string) => { const c = rows.find((x) => x.id === id); if (!c) throw Object.assign(new Error('No such channel'), { status: 404 }); return c; };
  const copy = (c: CredChannel): CredChannel => JSON.parse(JSON.stringify(c));
  return {
    list: async () => rows.map(copy),
    setField: async (id, field, value) => {
      const c = get(id);
      const f = c.fields.find((x) => x.key === field);
      if (!f) throw Object.assign(new Error('No such field'), { status: 404 });
      if (!value.trim()) throw Object.assign(new Error('value cannot be empty'), { status: 400 });
      f.present = true; // the value itself is dropped here, as the server never returns it
      c.set = c.fields.filter((x) => x.required).every((x) => x.present);
      c.changed_at = now().toISOString(); c.changed_by = who; c.status = 'unchecked';
      return copy(c);
    },
    startGrant: async () => { throw Object.assign(new Error('Sample data: no platform sign-in is available.'), { status: 503 }); },
    check: async (id) => {
      const c = get(id);
      const at = now().toISOString();
      let result: CheckResult;
      if (!c.set) result = { status: 'error', summary: 'Some required fields are not stored yet.', facts: [] };
      else if (c.status === 'needs_auth') result = { status: 'needs_auth', summary: 'The token is expired or revoked. Make a new one and store it.', facts: [] };
      else result = { status: 'ok', summary: 'Sample check: pretend the token works.', facts: [{ label: 'Sample facts', items: ['No platform was called'] }] };
      c.status = result.status === 'error' ? 'unchecked' : result.status;
      c.last_check = { at, summary: result.summary };
      return { result, credential: copy(c) };
    },
  };
}
