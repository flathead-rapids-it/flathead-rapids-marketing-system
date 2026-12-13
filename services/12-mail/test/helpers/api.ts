// Short calls into the real Express app (real middleware, real SQL on PGlite).
import request from 'supertest';
import app from '../../src/app';
import { manager } from './auth';
import { EMAILS, FAMILY } from './fixtures';

export const api = () => request(app);

export async function mkPerson(body: Record<string, unknown>) {
  const r = await api().post('/people').set(manager()).send(body);
  if (r.status !== 201) throw new Error(`mkPerson ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data as any;
}

export async function mkAddress(personId: string, address: string, extra: Record<string, unknown> = {}) {
  const r = await api().post(`/people/${personId}/addresses`).set(manager()).send({ address, ...extra });
  if (r.status !== 201) throw new Error(`mkAddress ${r.status} ${JSON.stringify(r.body)}`);
  return r.body as { data: any; recipients: any[]; offer: { open_relationships: any[] } };
}

export async function mkRelationship(body: Record<string, unknown>) {
  const r = await api().post('/relationships').set(manager()).send(body);
  if (r.status !== 201) throw new Error(`mkRelationship ${r.status} ${JSON.stringify(r.body)}`);
  return r.body as { data: any; recipients: any[] };
}

/** Joey (player), Jane and John (parents), each with their own address. Relationships are not made. */
export async function mkFamily() {
  const joey = await mkPerson(FAMILY.joey);
  const jane = await mkPerson(FAMILY.jane);
  const john = await mkPerson(FAMILY.john);
  const janeAddr = (await mkAddress(jane.id, EMAILS.jane)).data;
  const johnAddr = (await mkAddress(john.id, EMAILS.john)).data;
  return { joey, jane, john, janeAddr, johnAddr };
}

export const countRows = async (store: { query: (s: string) => Promise<{ rows: any[] }> }, table: string, where = 'true') =>
  Number((await store.query(`SELECT COUNT(*)::int AS n FROM ${table} WHERE ${where}`)).rows[0].n);

export async function mkSeason(name: string, starts_on: string, ends_on: string) {
  const r = await api().post('/seasons').set(manager()).send({ name, starts_on, ends_on });
  if (r.status !== 201) throw new Error(`mkSeason ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data as any;
}

export async function mkTeam(season_id: string, name: string, extra: Record<string, unknown> = {}) {
  const r = await api().post('/teams').set(manager()).send({ season_id, name, ...extra });
  if (r.status !== 201) throw new Error(`mkTeam ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data as any;
}

export async function mkRoster(team_id: string, body: Record<string, unknown>) {
  const r = await api().post(`/teams/${team_id}/roster`).set(manager()).send(body);
  if (r.status !== 201) throw new Error(`mkRoster ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data as any;
}
