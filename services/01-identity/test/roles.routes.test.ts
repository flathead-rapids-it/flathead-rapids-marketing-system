import express from 'express';
import request from 'supertest';

process.env.ENTRA_TENANT_ID = 'tenant';
process.env.ENTRA_CLIENT_ID = 'client';

const ME = 'a1b2c3d4-0000-4000-8000-00000000aaaa';
const BOB = 'b2b2b2b2-0000-4000-8000-00000000bbbb';
const CAT = 'c3c3c3c3-0000-4000-8000-00000000cccc';

let actorRoles: string[] = ['admin'];
jest.mock('@frys/auth-middleware', () => ({
  requireAuth: (_c: unknown, role?: string) => (req: any, res: any, next: any) => {
    req.user = { oid: ME, name: 'Me', roles: actorRoles };
    if (role && !req.user.roles.includes(role) && !req.user.roles.includes('admin')) return res.status(403).json({ code: 'FORBIDDEN' });
    next();
  },
}));
jest.mock('../src/db/client', () => ({ db: { query: jest.fn() } }));

import { createRolesRouter, adminGuard, WRITES_PER_MINUTE } from '../src/routes/roles';
import { GraphError, type Assignment } from '../src/graph';

const A = (id: string, pid: string, role: Assignment['role'], type: Assignment['principal_type'] = 'User', name = pid): Assignment => ({
  id, principal_id: pid, principal_type: type, name, upn: `${name}@x.org`, role, created_at: null,
});

let list: Assignment[];
let cfg: { connected: boolean; writeEnabled: boolean; missing: string[]; mode: string | null };
const graph = {
  config: () => cfg,
  listAssignments: jest.fn(async () => list),
  searchUsers: jest.fn(async () => []),
  getUser: jest.fn(async (id: string) => ({ id, name: 'New Person', upn: 'new@x.org' })),
  createAssignment: jest.fn(async () => 'new-assignment-id'),
  deleteAssignment: jest.fn(async () => undefined),
  appRoles: jest.fn(),
};
const calls: string[] = [];
let recent = 0;
const db = {
  query: jest.fn(async (sql: string, params?: unknown[]) => {
    if (/COUNT/.test(sql)) return { rows: [{ n: recent }] };
    if (/INSERT INTO role_audit/.test(sql)) calls.push(`audit:${(params as unknown[])[8]}`);
    return { rows: [] };
  }),
};

const app = () => {
  const a = express();
  a.use((req, res, next) => (req.method === 'OPTIONS' ? res.sendStatus(204) : next()));
  a.use(express.json());
  a.use('/roles', createRolesRouter(graph as any, db as any));
  return a;
};

beforeEach(() => {
  jest.clearAllMocks();
  actorRoles = ['admin'];
  recent = 0;
  calls.length = 0;
  cfg = { connected: true, writeEnabled: true, missing: [], mode: 'federated' };
  list = [A('as-me', ME, 'admin', 'User', 'Me'), A('as-bob', BOB, 'volunteer', 'User', 'Bob'), A('as-grp', CAT, 'marketing_manager', 'Group', 'Coaches')];
  db.query.mockImplementation(async (sql: string, params?: unknown[]) => {
    if (/COUNT/.test(sql)) return { rows: [{ n: recent }] };
    if (/INSERT INTO role_audit/.test(sql)) calls.push(`audit:${(params as unknown[])[8]}`);
    return { rows: [] };
  });
  graph.createAssignment.mockImplementation(async () => { calls.push('graph:create'); return 'new-assignment-id'; });
  graph.deleteAssignment.mockImplementation(async () => { calls.push('graph:delete'); });
});

describe('adminGuard', () => {
  it('refuses removing your own admin role', () => {
    expect(adminGuard({ all: list, target: [list[0]], newRole: 'volunteer', actorOid: ME })?.code).toBe('SELF_ADMIN');
  });
  it('refuses removing the last admin', () => {
    const all = [A('x', BOB, 'admin')];
    expect(adminGuard({ all, target: all, newRole: null, actorOid: ME })?.code).toBe('LAST_ADMIN');
  });
  it('allows removing an admin when another admin remains', () => {
    const all = [A('x', BOB, 'admin'), A('y', ME, 'admin')];
    expect(adminGuard({ all, target: [all[0]], newRole: 'volunteer', actorOid: ME })).toBeNull();
  });
  it('does nothing for a person who is not an admin', () => {
    expect(adminGuard({ all: list, target: [list[1]], newRole: null, actorOid: ME })).toBeNull();
  });
});

describe('CORS preflight', () => {
  it.each([
    ['GET', '/roles/status'],
    ['GET', '/roles/assignments'],
    ['GET', '/roles/users'],
    ['GET', '/roles/audit'],
    ['PUT', '/roles/assignments'],
    ['DELETE', '/roles/assignments/abc'],
  ])('OPTIONS before %s %s answers 204 with no sign-in', async (method, path) => {
    const res = await request(app()).options(path).set('Access-Control-Request-Method', method).set('Origin', 'https://x.example');
    expect(res.status).toBe(204);
  });
});

describe('access', () => {
  it('refuses a manager', async () => {
    actorRoles = ['marketing_manager'];
    expect((await request(app()).get('/roles/assignments')).status).toBe(403);
    expect((await request(app()).put('/roles/assignments').send({ principal_id: BOB, role: 'admin' })).status).toBe(403);
    expect(graph.createAssignment).not.toHaveBeenCalled();
  });
  it('says not connected, without crashing', async () => {
    cfg = { connected: false, writeEnabled: false, missing: ['GRAPH_CLIENT_ID'], mode: null };
    const st = await request(app()).get('/roles/status');
    expect(st.body).toEqual({ connected: false, write_enabled: false, missing: ['GRAPH_CLIENT_ID'], mode: null });
    const res = await request(app()).get('/roles/assignments');
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('NOT_CONNECTED');
  });
  it('turns a Graph refusal into a plain error', async () => {
    graph.listAssignments.mockRejectedValueOnce(new GraphError('Microsoft Graph refused this.', 'GRAPH_DENIED'));
    const res = await request(app()).get('/roles/assignments');
    expect(res.status).toBe(502);
    expect(res.body.code).toBe('GRAPH_DENIED');
  });
  it('rejects a person search that is too short or has odd characters', async () => {
    expect((await request(app()).get('/roles/users?q=a')).status).toBe(400);
    expect((await request(app()).get('/roles/users').query({ q: "x') or 1 eq 1 or ('" })).status).toBe(400);
    expect((await request(app()).get('/roles/users?q=ada')).status).toBe(200);
  });
});

describe('PUT /roles/assignments', () => {
  const put = (body: unknown) => request(app()).put('/roles/assignments').send(body as object);

  it('is switched off until the owner turns it on', async () => {
    cfg.writeEnabled = false;
    const res = await put({ principal_id: BOB, role: 'admin' });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('WRITE_OFF');
    expect(graph.createAssignment).not.toHaveBeenCalled();
  });
  it.each([[{ principal_id: 'nope', role: 'admin' }], [{ principal_id: BOB, role: 'root' }], [{ principal_id: BOB }], [undefined]])('rejects %j', async (b) => {
    expect((await put(b)).status).toBe(400);
  });
  it('writes the audit row first, then changes Entra, then records done', async () => {
    const res = await put({ principal_id: BOB, role: 'marketing_manager' });
    expect(res.status).toBe(200);
    expect(res.body.changed).toBe(true);
    expect(calls).toEqual(['audit:requested', 'graph:create', 'graph:delete', 'audit:done']);
    expect(graph.deleteAssignment).toHaveBeenCalledWith('as-bob');
  });
  it('changes nothing in Entra when the audit row cannot be written', async () => {
    db.query.mockImplementation(async (sql: string) => {
      if (/COUNT/.test(sql)) return { rows: [{ n: 0 }] };
      throw new Error('db down');
    });
    const res = await put({ principal_id: BOB, role: 'admin' });
    expect(res.status).toBe(500);
    expect(graph.createAssignment).not.toHaveBeenCalled();
  });
  it('is idempotent: the same role again changes nothing and writes no audit row', async () => {
    const res = await put({ principal_id: BOB, role: 'volunteer' });
    expect(res.status).toBe(200);
    expect(res.body.changed).toBe(false);
    expect(calls).toEqual([]);
    expect(graph.createAssignment).not.toHaveBeenCalled();
  });
  it('adds a role for a person who has none, named from Entra', async () => {
    const NEW = 'd4d4d4d4-0000-4000-8000-00000000dddd';
    const res = await put({ principal_id: NEW, role: 'volunteer', name: 'Spoofed' });
    expect(res.status).toBe(200);
    expect(graph.getUser).toHaveBeenCalledWith(NEW);
    expect(graph.deleteAssignment).not.toHaveBeenCalled();
    expect(db.query.mock.calls.find((c) => /INSERT INTO role_audit/.test(c[0]))![1]![4]).toBe('New Person');
  });
  it('refuses to take your own admin role', async () => {
    const res = await put({ principal_id: ME, role: 'volunteer' });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('SELF_ADMIN');
    expect(graph.createAssignment).not.toHaveBeenCalled();
  });
  it('refuses to demote the last admin', async () => {
    list = [A('as-bob', BOB, 'admin', 'User', 'Bob')];
    const res = await put({ principal_id: BOB, role: 'volunteer' });
    expect(res.body.code).toBe('LAST_ADMIN');
  });
  it('does not manage groups', async () => {
    const res = await put({ principal_id: CAT, role: 'admin' });
    expect(res.body.code).toBe('NOT_A_PERSON');
  });
  it('limits one admin to ' + WRITES_PER_MINUTE + ' changes a minute', async () => {
    recent = WRITES_PER_MINUTE;
    const res = await put({ principal_id: BOB, role: 'admin' });
    expect(res.status).toBe(429);
    expect(res.headers['retry-after']).toBe('60');
    expect(graph.createAssignment).not.toHaveBeenCalled();
  });
  it('records a failed change', async () => {
    graph.createAssignment.mockRejectedValueOnce(new GraphError('x', 'GRAPH_DENIED'));
    const res = await put({ principal_id: BOB, role: 'admin' });
    expect(res.status).toBe(502);
    expect(calls).toEqual(['audit:requested', 'audit:failed']);
  });
});

describe('DELETE /roles/assignments/:id', () => {
  const del = (id: string) => request(app()).delete(`/roles/assignments/${id}`);

  it('removes a person role and records it', async () => {
    const res = await del('as-bob-0000000');
    expect(res.body).toEqual({ changed: false }); // not in the list: already gone
    list = [...list, A('as-bob-0000000', BOB, 'volunteer')];
    const ok = await del('as-bob-0000000');
    expect(ok.body).toEqual({ changed: true });
    expect(calls).toEqual(['audit:requested', 'graph:delete', 'audit:done']);
  });
  it('refuses your own admin role, a group row and a role that is not ours', async () => {
    list = [A('as-me-000000000', ME, 'admin'), A('as-grp-00000000', CAT, 'volunteer', 'Group'), A('as-def-00000000', BOB, null), A('as-adm-00000000', 'e5e5e5e5-0000-4000-8000-00000000eeee', 'admin')];
    expect((await del('as-me-000000000')).body.code).toBe('SELF_ADMIN');
    expect((await del('as-grp-00000000')).body.code).toBe('NOT_A_PERSON');
    expect((await del('as-def-00000000')).body.code).toBe('NOT_OURS');
    expect(graph.deleteAssignment).not.toHaveBeenCalled();
  });
  it('refuses to remove the last admin', async () => {
    list = [A('as-adm-00000000', BOB, 'admin')];
    expect((await del('as-adm-00000000')).body.code).toBe('LAST_ADMIN');
  });
  it('rejects an odd id', async () => {
    expect((await del('a%20b')).status).toBe(400);
  });
});

describe('GET /roles/audit', () => {
  it('lists the last changes, never the requested rows', async () => {
    await request(app()).get('/roles/audit');
    expect(db.query.mock.calls[0][0]).toMatch(/outcome <> 'requested'/);
  });
});

describe('write power: concurrency, guests, permission not granted', () => {
  const put = (b: object) => request(app()).put('/roles/assignments').send(b);
  const del = (id: string, q = '') => request(app()).delete(`/roles/assignments/${id}${q}`);

  it('refuses a change when the role moved since the page loaded', async () => {
    const res = await put({ principal_id: BOB, role: 'admin', from: 'marketing_manager' });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('CHANGED');
    expect(graph.createAssignment).not.toHaveBeenCalled();
    expect((await put({ principal_id: BOB, role: 'admin', from: 'volunteer' })).status).toBe(200);
  });
  it('treats from=null as "had no role"', async () => {
    expect((await put({ principal_id: BOB, role: 'admin', from: null })).body.code).toBe('CHANGED');
    expect((await put({ principal_id: CAT.replace('c3', 'd4'), role: 'volunteer', from: null })).status).toBe(200);
  });
  it('rejects a bad from', async () => {
    expect((await put({ principal_id: BOB, role: 'admin', from: 'root' })).status).toBe(400);
  });
  it('delete refuses when the seen role differs', async () => {
    list = [...list, A('as-bob-0000000', BOB, 'volunteer')];
    expect((await del('as-bob-0000000', '?role=admin')).body.code).toBe('CHANGED');
    expect((await del('as-bob-0000000', '?role=volunteer')).body).toEqual({ changed: true });
  });
  it('a guest becomes admin only with an explicit confirm', async () => {
    list = [...list, { ...A('as-gst-0000000', BOB, 'volunteer', 'User', 'Gus'), guest: true }];
    list = list.filter((a) => a.id !== 'as-bob');
    const no = await put({ principal_id: BOB, role: 'admin' });
    expect(no.status).toBe(409);
    expect(no.body.code).toBe('GUEST_ADMIN_CONFIRM');
    expect(graph.createAssignment).not.toHaveBeenCalled();
    expect((await put({ principal_id: BOB, role: 'admin', confirm_guest_admin: true })).status).toBe(200);
    // a guest as manager needs no extra confirm
    list = [{ ...A('as-gst-0000000', BOB, 'volunteer', 'User', 'Gus'), guest: true }, A('as-me', ME, 'admin', 'User', 'Me')];
    expect((await put({ principal_id: BOB, role: 'marketing_manager' })).status).toBe(200);
  });
  it('says role changes are not enabled when Microsoft refuses the write', async () => {
    graph.createAssignment.mockRejectedValueOnce(new GraphError('x', 'WRITE_NOT_GRANTED', 409));
    const res = await put({ principal_id: BOB, role: 'admin' });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('WRITE_NOT_GRANTED');
    expect(calls).toEqual(['audit:requested', 'audit:failed']);
  });
});
