// Read-only: list permissions of the stored Meta token. GET only. Prints names + status, never the token.
import { SecretsManagerClient, GetSecretValueCommand } from '@aws-sdk/client-secrets-manager';

const G = 'https://graph.facebook.com/v21.0';
const sm = new SecretsManagerClient({ region: 'us-east-2' });
const r = await sm.send(new GetSecretValueCommand({ SecretId: 'frys-staging/channels/meta-system-user-token' }));
const secret = (r.SecretString ?? '').trim();
if (!secret) { console.log('secret empty'); process.exit(1); }

const get = async (path, params = {}) => {
  const u = new URL(G + path);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  const res = await fetch(u, { method: 'GET', headers: { Authorization: `Bearer ${secret}` } });
  const j = await res.json().catch(() => ({}));
  return { ok: res.ok, j, err: j.error ? `${j.error.type} ${j.error.code}` : `HTTP ${res.status}` };
};

const dbg = await get('/debug_token', { input_token: secret });
const scopes = dbg.ok ? [...(dbg.j.data?.scopes ?? [])].sort() : [];
console.log(`endpoint: GET /debug_token ${dbg.ok ? 'ok' : dbg.err}`);
for (const s of scopes) console.log(`${s}: granted`);

const perms = await get('/me/permissions');
console.log(`endpoint: GET /me/permissions ${perms.ok ? 'ok' : perms.err}`);
if (perms.ok) for (const p of [...perms.j.data].sort((a, b) => a.permission.localeCompare(b.permission))) console.log(`${p.permission}: ${p.status}`);
const all = new Set([...scopes, ...(perms.ok ? perms.j.data.filter(p => p.status === 'granted').map(p => p.permission) : [])]);
console.log(`instagram_manage_contents: ${all.has('instagram_manage_contents') ? 'YES' : 'NO'}`);
