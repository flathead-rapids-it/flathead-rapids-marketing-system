// Read-only Meta check. GET only. Never prints the secret value.
import { SecretsManagerClient, GetSecretValueCommand } from '@aws-sdk/client-secrets-manager';

const PAGE = '310298758991390';
const IG = '17841400763565739';
const G = 'https://graph.facebook.com/v21.0';

const sm = new SecretsManagerClient({ region: 'us-east-2' });
const r = await sm.send(new GetSecretValueCommand({ SecretId: 'frys-staging/channels/meta-system-user-token' }));
const secret = (r.SecretString ?? '').trim();
if (!secret) { console.log('secret empty: NO'); process.exit(1); }

async function get(path, params = {}) {
  const u = new URL(G + path);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  const res = await fetch(u, { method: 'GET', headers: { Authorization: `Bearer ${secret}` } });
  const j = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, j, err: j.error ? `${j.error.type} ${j.error.code}: ${j.error.message}` : null };
}
const out = (k, v) => console.log(`${k}: ${v}`);

const me = await get('/me', { fields: 'id,name' });
out('Token valid (GET /me)', me.ok ? `YES (${me.j.name})` : `NO ${me.err}`);

const dbg = await get('/debug_token', { input_token: secret });
if (dbg.ok) {
  const d = dbg.j.data ?? {};
  out('Token type', d.type);
  out('Token expires_at (0 = never)', d.expires_at);
  out('Token valid flag', d.is_valid);
  out('App id', d.app_id);
  out('Granted scopes', (d.scopes ?? []).join(', '));
  out('Granular targets', JSON.stringify((d.granular_scopes ?? []).map(g => ({ scope: g.scope, targets: g.target_ids }))));
} else out('debug_token', `NO ${dbg.err}`);

const app = dbg.ok && dbg.j.data?.app_id ? await get(`/${dbg.j.data.app_id}`, { fields: 'name,link' }) : null;
if (app) out('App', app.ok ? app.j.name : `not visible: ${app.err}`);

const page = await get(`/${PAGE}`, { fields: 'name,access_token,instagram_business_account' });
out('Page reachable', page.ok ? `YES (${page.j.name})` : `NO ${page.err}`);
if (page.ok) {
  out('Page access token obtainable', page.j.access_token ? 'YES' : 'NO');
  out('Page links an Instagram account', page.j.instagram_business_account ? `YES (id ${page.j.instagram_business_account.id}, matches expected: ${page.j.instagram_business_account.id === IG})` : 'NO');
}

const ig = await get(`/${IG}`, { fields: 'username,name' });
out('Instagram reachable', ig.ok ? `YES (@${ig.j.username})` : `NO ${ig.err}`);
