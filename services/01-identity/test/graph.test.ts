import { createGraph, graphConfig, GraphError } from '../src/graph';

const ENV = {
  ENTRA_TENANT_ID: 'tenant-1',
  ENTRA_CLIENT_ID: 'app-client',
  GRAPH_CLIENT_ID: 'graph-client',
  GRAPH_AUTH: 'secret',
  GRAPH_CLIENT_SECRET: 's3cret-value',
};
const R_ADMIN = '11111111-1111-4111-8111-111111111111';
const R_VOL = '33333333-3333-4333-8333-333333333333';
const SP = '99999999-9999-4999-8999-999999999999';
const U1 = 'a1a1a1a1-0000-4000-8000-0000000000a1';
const G1 = 'b2b2b2b2-0000-4000-8000-0000000000b2';
const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body }) as unknown as Response;

type Call = { method: string; url: string; body?: string; auth?: string };
function fakeFetch(handler: (c: Call) => Response | undefined) {
  const seen: Call[] = [];
  const f = jest.fn(async (url: string, init: any) => {
    const call = { method: init?.method ?? 'GET', url: String(url), body: init?.body ? String(init.body) : undefined, auth: init?.headers?.authorization };
    seen.push(call);
    if (call.url.includes('login.microsoftonline.com')) return json(200, { access_token: 'tok', expires_in: 3600 });
    return handler(call) ?? json(404, {});
  });
  return { f: f as unknown as typeof fetch, seen };
}
const spAnswer = () =>
  json(200, {
    id: SP,
    appRoles: [
      { id: R_ADMIN, value: 'admin', isEnabled: true },
      { id: R_VOL, value: 'volunteer', isEnabled: true },
      { id: '44444444-4444-4444-8444-444444444444', value: 'something_else', isEnabled: true },
    ],
  });

describe('graphConfig', () => {
  it('names what is missing', () => {
    expect(graphConfig({}).connected).toBe(false);
    expect(graphConfig({ ...ENV, GRAPH_CLIENT_SECRET: undefined }).missing).toContain('GRAPH_CLIENT_SECRET');
  });
  it('needs no secret in federated mode', () => {
    expect(graphConfig({ ...ENV, GRAPH_AUTH: 'federated', GRAPH_CLIENT_SECRET: undefined }).connected).toBe(true);
  });
  it('changes need ROLES_WRITE_ENABLED=true as well', () => {
    expect(graphConfig(ENV).writeEnabled).toBe(false);
    expect(graphConfig({ ...ENV, ROLES_WRITE_ENABLED: 'true' }).writeEnabled).toBe(true);
    expect(graphConfig({ ROLES_WRITE_ENABLED: 'true' }).writeEnabled).toBe(false);
  });
});

describe('graph client', () => {
  it('refuses to call Graph when not connected', async () => {
    const g = createGraph({ env: {} });
    await expect(g.listAssignments()).rejects.toMatchObject({ code: 'NOT_CONNECTED' });
  });

  it('federated mode sends the AWS token as a client assertion, with no secret', async () => {
    const { f, seen } = fakeFetch((c) => (c.url.includes('/servicePrincipals(appId=') ? spAnswer() : undefined));
    const g = createGraph({ env: { ...ENV, GRAPH_AUTH: 'federated', GRAPH_CLIENT_SECRET: undefined }, fetch: f, assertion: async () => 'aws-jwt' });
    await g.appRoles();
    const body = new URLSearchParams(seen[0].body);
    expect(body.get('client_assertion')).toBe('aws-jwt');
    expect(body.get('client_assertion_type')).toBe('urn:ietf:params:oauth:client-assertion-type:jwt-bearer');
    expect(body.get('client_secret')).toBeNull();
    expect(body.get('scope')).toBe('https://graph.microsoft.com/.default');
  });

  it('lists assignments: maps role ids to our roles, ignores other roles, adds the UPN', async () => {
    const { f } = fakeFetch((c) => {
      if (c.url.includes('/servicePrincipals(appId=')) return spAnswer();
      if (c.url.includes('appRoleAssignedTo'))
        return json(200, {
          value: [
            { id: 'A1', principalId: U1, principalType: 'User', principalDisplayName: 'Ada', appRoleId: R_ADMIN, createdDateTime: '2026-01-01T00:00:00Z' },
            { id: 'A2', principalId: G1, principalType: 'Group', principalDisplayName: 'Coaches', appRoleId: R_VOL },
            { id: 'A3', principalId: U1, principalType: 'User', principalDisplayName: 'Ada', appRoleId: '00000000-0000-0000-0000-000000000000' },
          ],
        });
      if (c.url.endsWith('/$batch')) return json(200, { responses: [{ id: '0', status: 200, body: { displayName: 'Ada L', userPrincipalName: 'ada@club.org' } }] });
      return undefined;
    });
    const rows = await createGraph({ env: ENV, fetch: f }).listAssignments();
    expect(rows.map((r) => [r.id, r.role, r.principal_type, r.upn])).toEqual([
      ['A1', 'admin', 'User', 'ada@club.org'],
      ['A2', 'volunteer', 'Group', null],
      ['A3', null, 'User', 'ada@club.org'],
    ]);
  });

  it('create posts only this app, a role id read from Entra, and the person', async () => {
    const { f, seen } = fakeFetch((c) => (c.url.includes('/servicePrincipals(appId=') ? spAnswer() : c.method === 'POST' ? json(201, { id: 'NEW' }) : undefined));
    const id = await createGraph({ env: ENV, fetch: f }).createAssignment(U1, 'admin');
    expect(id).toBe('NEW');
    const post = seen.find((c) => c.url.endsWith('/appRoleAssignedTo'))!;
    expect(JSON.parse(post.body!)).toEqual({ principalId: U1, resourceId: SP, appRoleId: R_ADMIN });
    expect(post.auth).toBe('Bearer tok');
  });

  it('refuses a role the app does not have in Entra', async () => {
    const { f } = fakeFetch((c) => (c.url.includes('/servicePrincipals(appId=') ? spAnswer() : undefined));
    await expect(createGraph({ env: ENV, fetch: f }).createAssignment(U1, 'marketing_manager')).rejects.toMatchObject({ code: 'ROLE_MISSING' });
  });

  it('delete uses the assignment under this app', async () => {
    const { f, seen } = fakeFetch((c) => (c.url.includes('/servicePrincipals(appId=') ? spAnswer() : c.method === 'DELETE' ? ({ ok: true, status: 204, json: async () => ({}) } as Response) : undefined));
    await createGraph({ env: ENV, fetch: f }).deleteAssignment('A1');
    expect(seen.at(-1)!.method).toBe('DELETE');
    expect(seen.at(-1)!.url).toBe(`https://graph.microsoft.com/v1.0/servicePrincipals/${SP}/appRoleAssignedTo/A1`);
  });

  it('turns 403 into GRAPH_DENIED and 429 into GRAPH_BUSY, without the Graph text', async () => {
    const denied = fakeFetch((c) => (c.url.includes('/servicePrincipals(appId=') ? json(403, { error: { code: 'Authorization_RequestDenied', message: 'secret detail' } }) : undefined));
    const err = await createGraph({ env: ENV, fetch: denied.f }).appRoles().catch((e) => e);
    expect(err).toBeInstanceOf(GraphError);
    expect(err.code).toBe('GRAPH_DENIED');
    expect(err.message).not.toMatch(/secret detail/);
    const busy = fakeFetch(() => json(429, {}));
    await expect(createGraph({ env: ENV, fetch: busy.f }).appRoles()).rejects.toMatchObject({ code: 'GRAPH_BUSY', status: 503 });
  });

  it('never follows a next-page link off Graph, so the token cannot leak', async () => {
    const { f, seen } = fakeFetch((c) =>
      c.url.includes('/servicePrincipals(appId=') ? spAnswer() : c.url.includes('appRoleAssignedTo') ? json(200, { value: [], '@odata.nextLink': 'https://evil.example/steal' }) : undefined
    );
    await expect(createGraph({ env: ENV, fetch: f }).listAssignments()).rejects.toMatchObject({ code: 'GRAPH_FAILED' });
    expect(seen.some((c) => c.url.includes('evil.example'))).toBe(false);
  });

  it('doubles a quote in a person search', async () => {
    const { f, seen } = fakeFetch(() => json(200, { value: [] }));
    await createGraph({ env: ENV, fetch: f }).searchUsers("o'neil");
    expect(decodeURIComponent(seen.at(-1)!.url)).toContain("startswith(displayName,'o''neil')");
  });
});

describe('guests and refused writes', () => {
  it('shows a guest by real email and flags them', async () => {
    const { f } = fakeFetch((c) => (c.url.includes('/users?') ? json(200, { value: [{ id: U1, displayName: 'Jo', userPrincipalName: 'jo_gmail.com#EXT#@t.onmicrosoft.com', mail: 'jo@gmail.com', userType: 'Guest' }] }) : undefined));
    const [u] = await createGraph({ env: ENV, fetch: f }).searchUsers('jo');
    expect(u).toEqual({ id: U1, name: 'Jo', upn: 'jo@gmail.com', guest: true });
  });
  it('a refused create or delete means the write permission is not granted', async () => {
    const mk = () => fakeFetch((c) => (c.url.includes('/servicePrincipals(appId=') ? spAnswer() : json(403, { error: { code: 'Authorization_RequestDenied' } })));
    await expect(createGraph({ env: ENV, fetch: mk().f }).createAssignment(U1, 'admin')).rejects.toMatchObject({ code: 'WRITE_NOT_GRANTED', status: 409 });
    await expect(createGraph({ env: ENV, fetch: mk().f }).deleteAssignment('A1')).rejects.toMatchObject({ code: 'WRITE_NOT_GRANTED' });
  });
  it('caches a repeated search for a minute', async () => {
    const { f, seen } = fakeFetch(() => json(200, { value: [] }));
    const g = createGraph({ env: ENV, fetch: f });
    await g.searchUsers('ann'); await g.searchUsers('ANN');
    expect(seen.filter((c) => c.url.includes('/users?')).length).toBe(1);
  });
});
