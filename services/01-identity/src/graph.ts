// Microsoft Graph client for the "Users and roles" screen. Reads and changes who holds which app role of THIS app
// (Entra: Enterprise applications > FRYS Marketing > Users and groups).
//
// Sign-in to Graph is app-only (client credentials) as a separate app registration, never the portal's own app.
// Two ways to prove who we are, chosen by GRAPH_AUTH:
//   federated  the Lambda role asks AWS STS for a signed token (GetWebIdentityToken) and Entra trusts it. No secret exists.
//   secret     a client secret kept in Secrets Manager (GRAPH_CLIENT_SECRET, read at start-up by @frys/lambda-http).
// Nothing here is ever logged or sent to the browser: no token, no secret, no assertion.
//
// shortcut: caches are per Lambda instance (30 s lists, 5 min role ids). Upgrade only if instances disagree in practice.
import { STSClient, GetWebIdentityTokenCommand } from '@aws-sdk/client-sts';

export const ROLE_VALUES = ['admin', 'marketing_manager', 'volunteer'] as const;
export type RoleValue = (typeof ROLE_VALUES)[number];

const GRAPH = 'https://graph.microsoft.com/v1.0';
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isGuid = (s: unknown): s is string => typeof s === 'string' && GUID.test(s);

export class GraphError extends Error {
  constructor(
    message: string,
    /** Our own code, safe to show: NOT_CONNECTED, GRAPH_DENIED, GRAPH_BUSY, GRAPH_FAILED, ... */
    public code: string,
    public status = 502
  ) {
    super(message);
  }
}

/** Shown to the admin when Microsoft refuses a change: the owner has not granted the write permission yet. */
export const WRITE_NOT_GRANTED_TEXT = 'Role changes are not enabled yet. The owner must grant the permission (docs/users-and-roles.md, step 5).';

export type GraphEnv = Record<string, string | undefined>;

export interface GraphConfig {
  /** Everything needed to read is present. */
  connected: boolean;
  /** Names of the settings still missing. */
  missing: string[];
  mode: 'federated' | 'secret' | null;
  /** Changes are switched on (ROLES_WRITE_ENABLED=true) as well as connected. */
  writeEnabled: boolean;
  tenantId: string;
  appClientId: string;
  graphClientId: string;
}

export function graphConfig(env: GraphEnv = process.env): GraphConfig {
  const mode = env.GRAPH_AUTH === 'federated' || env.GRAPH_AUTH === 'secret' ? env.GRAPH_AUTH : null;
  const missing: string[] = [];
  if (!env.GRAPH_CLIENT_ID) missing.push('GRAPH_CLIENT_ID');
  if (!mode) missing.push('GRAPH_AUTH (federated or secret)');
  if (mode === 'secret' && !env.GRAPH_CLIENT_SECRET) missing.push('GRAPH_CLIENT_SECRET');
  if (!env.ENTRA_TENANT_ID) missing.push('ENTRA_TENANT_ID');
  if (!env.ENTRA_CLIENT_ID) missing.push('ENTRA_CLIENT_ID');
  const connected = missing.length === 0;
  return {
    connected,
    missing,
    mode,
    writeEnabled: connected && env.ROLES_WRITE_ENABLED === 'true',
    tenantId: env.ENTRA_TENANT_ID ?? '',
    appClientId: env.ENTRA_CLIENT_ID ?? '',
    graphClientId: env.GRAPH_CLIENT_ID ?? '',
  };
}

type Fetch = typeof fetch;
export interface GraphDeps {
  env?: GraphEnv;
  fetch?: Fetch;
  /** Returns the signed token from AWS STS for the federated mode. */
  assertion?: () => Promise<string>;
  now?: () => number;
}

async function stsAssertion(region: string | undefined): Promise<string> {
  const out = await new STSClient({ region }).send(
    new GetWebIdentityTokenCommand({ Audience: ['api://AzureADTokenExchange'], SigningAlgorithm: 'RS256', DurationSeconds: 300 })
  );
  if (!out.WebIdentityToken) throw new GraphError('AWS did not give a sign-in token.', 'GRAPH_FAILED');
  return out.WebIdentityToken;
}

export type Assignment = {
  id: string;
  principal_id: string;
  principal_type: 'User' | 'Group' | 'ServicePrincipal';
  name: string;
  upn: string | null;
  /** One of our three roles, or null for "default access" or a role this app no longer has. */
  role: RoleValue | null;
  created_at: string | null;
  /** An outside person (contractor): shown by email, because their sign-in name is long and odd. */
  guest?: boolean;
};

export type FoundUser = { id: string; name: string; upn: string | null; guest: boolean };

/** What to show as the "email": a guest's real mail, not their long #EXT# sign-in name. */
const shownUpn = (u: any): string | null => (u?.userType === 'Guest' && u?.mail ? u.mail : u?.userPrincipalName ?? null);

export function createGraph(deps: GraphDeps = {}) {
  const env = deps.env ?? process.env;
  const doFetch: Fetch = deps.fetch ?? fetch;
  const now = deps.now ?? Date.now;
  const cfg = () => graphConfig(env);
  let token: { value: string; exp: number } | null = null;
  let roles: { at: number; spId: string; byValue: Map<RoleValue, string>; byId: Map<string, RoleValue> } | null = null;
  let list: { at: number; data: Assignment[] } | null = null;

  function need() {
    const c = cfg();
    if (!c.connected) throw new GraphError('Microsoft Graph is not connected yet.', 'NOT_CONNECTED', 409);
    return c;
  }

  async function accessToken(): Promise<string> {
    if (token && token.exp - 60_000 > now()) return token.value;
    const c = need();
    const body = new URLSearchParams({ client_id: c.graphClientId, scope: 'https://graph.microsoft.com/.default', grant_type: 'client_credentials' });
    if (c.mode === 'secret') {
      body.set('client_secret', env.GRAPH_CLIENT_SECRET!);
    } else {
      const jwt = await (deps.assertion ?? (() => stsAssertion(env.AWS_REGION)))();
      body.set('client_assertion_type', 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer');
      body.set('client_assertion', jwt);
    }
    let res: Response;
    try {
      res = await doFetch(`https://login.microsoftonline.com/${encodeURIComponent(c.tenantId)}/oauth2/v2.0/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body,
        signal: AbortSignal.timeout(8000),
      });
    } catch {
      throw new GraphError('Could not reach Microsoft sign-in.', 'GRAPH_FAILED');
    }
    const data: any = await res.json().catch(() => ({}));
    if (!res.ok || typeof data.access_token !== 'string') {
      // Only the Microsoft error name (for example invalid_client) is kept. The description can echo input.
      console.error('graph sign-in failed', res.status, typeof data.error === 'string' ? data.error : '');
      throw new GraphError('Microsoft refused the sign-in of this connection. Check the app registration and its credential.', 'GRAPH_DENIED');
    }
    token = { value: data.access_token, exp: now() + Number(data.expires_in ?? 600) * 1000 };
    return token.value;
  }

  /** One Graph call. `url` is a path under /v1.0 or a full next-page link on graph.microsoft.com. */
  async function call(method: string, url: string, body?: unknown, extra: Record<string, string> = {}): Promise<any> {
    const full = url.startsWith('https://') ? url : `${GRAPH}${url}`;
    // A next-page link comes from Graph's own answer, but never send our token anywhere else.
    if (!full.startsWith('https://graph.microsoft.com/')) throw new GraphError('Unexpected link in the answer.', 'GRAPH_FAILED');
    let res: Response;
    try {
      res = await doFetch(full, {
        method,
        headers: { authorization: `Bearer ${await accessToken()}`, ...(body ? { 'content-type': 'application/json' } : {}), ...extra },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(10_000),
      });
    } catch (e) {
      if (e instanceof GraphError) throw e;
      throw new GraphError('Could not reach Microsoft Graph.', 'GRAPH_FAILED');
    }
    if (res.status === 204) return null;
    const data: any = await res.json().catch(() => ({}));
    if (res.ok) return data;
    const name = typeof data?.error?.code === 'string' ? data.error.code : '';
    console.error('graph call failed', method, res.status, name); // never the body: it can hold names
    if (res.status === 401 || res.status === 403) {
      token = null;
      throw new GraphError('Microsoft Graph refused this. The permission may not be granted yet.', 'GRAPH_DENIED');
    }
    if (res.status === 429 || res.status === 503) throw new GraphError('Microsoft is busy. Try again in a minute.', 'GRAPH_BUSY', 503);
    if (res.status === 404) throw new GraphError('Not found in Microsoft Entra.', 'NOT_FOUND', 404);
    if (res.status === 400 && name === 'Request_BadRequest') throw new GraphError('Microsoft refused the change: it may already exist.', 'GRAPH_REJECTED', 409);
    throw new GraphError('Microsoft Graph failed.', 'GRAPH_FAILED');
  }

  /** This app's service principal id and its three app roles (ids read live, never hard-coded). */
  async function appRoles() {
    if (roles && now() - roles.at < 300_000) return roles;
    const c = need();
    const sp = await call('GET', `/servicePrincipals(appId='${c.appClientId}')?$select=id,appRoles`);
    const byValue = new Map<RoleValue, string>();
    const byId = new Map<string, RoleValue>();
    for (const r of sp.appRoles ?? []) {
      if (r.isEnabled !== false && (ROLE_VALUES as readonly string[]).includes(r.value) && isGuid(r.id)) {
        byValue.set(r.value, r.id);
        byId.set(String(r.id).toLowerCase(), r.value);
      }
    }
    if (!isGuid(sp.id)) throw new GraphError('The app was not found in Microsoft Entra.', 'GRAPH_FAILED');
    roles = { at: now(), spId: sp.id, byValue, byId };
    return roles;
  }

  async function userDetails(ids: string[]): Promise<Map<string, { name: string; upn: string | null; guest: boolean }>> {
    const out = new Map<string, { name: string; upn: string | null; guest: boolean }>();
    for (let i = 0; i < ids.length; i += 20) {
      const chunk = ids.slice(i, i + 20);
      const res = await call('POST', '/$batch', {
        requests: chunk.map((id, n) => ({ id: String(n), method: 'GET', url: `/users/${id}?$select=id,displayName,userPrincipalName,mail,userType` })),
      });
      for (const r of res.responses ?? []) {
        const id = chunk[Number(r.id)];
        if (id && r.status === 200) out.set(id, { name: r.body?.displayName ?? '', upn: shownUpn(r.body), guest: r.body?.userType === 'Guest' });
      }
    }
    return out;
  }

  /** Everyone and every group assigned a role of this app. Groups are not opened. Cached 30 s. */
  async function listAssignments(fresh = false): Promise<Assignment[]> {
    if (!fresh && list && now() - list.at < 30_000) return list.data;
    const r = await appRoles();
    const rows: any[] = [];
    let url: string | undefined = `/servicePrincipals/${r.spId}/appRoleAssignedTo?$top=100`;
    for (let page = 0; url && page < 20; page++) {
      const data: any = await call('GET', url);
      rows.push(...(data.value ?? []));
      url = data['@odata.nextLink'];
    }
    const users = [...new Set(rows.filter((a) => a.principalType === 'User' && isGuid(a.principalId)).map((a) => String(a.principalId)))].slice(0, 400);
    const details = await userDetails(users).catch(() => new Map());
    const data: Assignment[] = rows.map((a) => ({
      id: String(a.id),
      principal_id: String(a.principalId),
      principal_type: a.principalType,
      name: String(a.principalDisplayName ?? ''),
      upn: details.get(String(a.principalId))?.upn ?? null,
      guest: details.get(String(a.principalId))?.guest ?? false,
      role: r.byId.get(String(a.appRoleId).toLowerCase()) ?? null,
      created_at: a.createdDateTime ?? null,
    }));
    list = { at: now(), data };
    return data;
  }

  // shortcut: a per-instance 60 s answer cache keeps typing within Graph's limits. Upgrade only if instances disagree in practice.
  const found = new Map<string, { at: number; data: FoundUser[] }>();

  /** People and guests (contractors) whose name, email or sign-in name starts with q. */
  async function searchUsers(q: string): Promise<FoundUser[]> {
    need();
    const key = q.toLowerCase();
    const hit = found.get(key);
    if (hit && now() - hit.at < 60_000) return hit.data;
    const s = q.replace(/'/g, "''");
    const filter = `startswith(displayName,'${s}') or startswith(userPrincipalName,'${s}') or startswith(mail,'${s}')`;
    const select = 'id,displayName,userPrincipalName,mail,userType';
    const res = await call('GET', `/users?$filter=${encodeURIComponent(filter)}&$select=${select}&$top=10`);
    const data: FoundUser[] = (res.value ?? []).filter((u: any) => isGuid(u.id)).map((u: any) => ({ id: u.id, name: u.displayName ?? '', upn: shownUpn(u), guest: u.userType === 'Guest' }));
    if (found.size >= 50) found.clear();
    found.set(key, { at: now(), data });
    return data;
  }

  async function getUser(id: string): Promise<FoundUser> {
    if (!isGuid(id)) throw new GraphError('Bad person id.', 'BAD_REQUEST', 400);
    const u = await call('GET', `/users/${id}?$select=id,displayName,userPrincipalName,mail,userType`);
    return { id, name: u.displayName ?? '', upn: shownUpn(u), guest: u.userType === 'Guest' };
  }

  /** A change that Graph refuses (401/403) after reading worked means the write permission is not granted yet. */
  async function writeCall(method: string, url: string, body?: unknown): Promise<any> {
    try {
      return await call(method, url, body);
    } catch (e) {
      if (e instanceof GraphError && e.code === 'GRAPH_DENIED') throw new GraphError(WRITE_NOT_GRANTED_TEXT, 'WRITE_NOT_GRANTED', 409);
      throw e;
    }
  }

  async function createAssignment(principalId: string, role: RoleValue): Promise<string> {
    const r = await appRoles();
    const appRoleId = r.byValue.get(role);
    if (!appRoleId) throw new GraphError(`The app has no enabled "${role}" role in Entra.`, 'ROLE_MISSING', 409);
    if (!isGuid(principalId)) throw new GraphError('Bad person id.', 'BAD_REQUEST', 400);
    const made = await writeCall('POST', `/servicePrincipals/${r.spId}/appRoleAssignedTo`, { principalId, resourceId: r.spId, appRoleId });
    list = null;
    return String(made.id);
  }

  async function deleteAssignment(assignmentId: string): Promise<void> {
    const r = await appRoles();
    await writeCall('DELETE', `/servicePrincipals/${r.spId}/appRoleAssignedTo/${encodeURIComponent(assignmentId)}`);
    list = null;
  }

  return { config: cfg, listAssignments, searchUsers, getUser, createAssignment, deleteAssignment, appRoles };
}

export type Graph = ReturnType<typeof createGraph>;
