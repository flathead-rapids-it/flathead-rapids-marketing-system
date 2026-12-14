import { ApiError } from '../lib/api';
import {
  ADDRESS_BADGE, createPersonWithContacts, emailLooksValid, parseGender, phoneLooksValid, postalLine, applyProgress, applyUntilDone, countLines, fetchProblems, parsePlayer, parseStatus, parseTab, peopleApi, peopleQuery, personHref,
  ruleFrom, ruleText, serviceDown, skipText, teamHref, uploadCsv, type ApplyStep,
} from '../lib/people-api';

const calls: [string, string, unknown][] = [];
const fake = { request: jest.fn(async (m: string, p: string, b?: unknown) => { calls.push([m, p, b]); return { data: [] } as never; }) };
beforeEach(() => { calls.length = 0; });

describe('peopleApi paths', () => {
  const api = peopleApi(fake as never);
  it('lists people with the filters in the query', async () => {
    await api.people(peopleQuery({ q: ' Joey ', status: 'inactive', player: 'players', page: 2 }));
    expect(calls[0]).toEqual(['GET', '/mail/v1/people?q=Joey&status=inactive&is_player=true&limit=50&offset=100', undefined]);
  });
  it('sends no status for "all" and no is_player for "everyone"', async () => {
    await api.people(peopleQuery({ q: null, status: 'all', player: 'all', page: 0 }));
    expect(calls[0][1]).toBe('/mail/v1/people?limit=50&offset=0');
  });
  it('encodes ids and sends the removal reason', async () => {
    await api.removeAddress('a b', 'c/d', 'changed');
    expect(calls[0][1]).toBe('/mail/v1/people/a%20b/addresses/c%2Fd?reason=changed');
  });
  it('asks only for open mail links and ends a relationship with a reason', async () => {
    await api.playerRecipients('p1');
    await api.endRelationship('r1', 'changed');
    expect(calls[0][1]).toBe('/mail/v1/players/p1/recipients?open=true');
    expect(calls[1]).toEqual(['POST', '/mail/v1/relationships/r1/end', { end_reason: 'changed' }]);
  });
  it('checks a roster copy first with dry_run', async () => {
    await api.copyRoster('t2', { from_team_id: 't1', dry_run: true });
    expect(calls[0]).toEqual(['POST', '/mail/v1/teams/t2/copy-roster', { from_team_id: 't1', dry_run: true }]);
  });
  it('previews a group or a segment', async () => {
    await api.preview({ group_id: 'g' });
    expect(calls[0]).toEqual(['POST', '/mail/v1/audience/preview', { group_id: 'g' }]);
  });
});

describe('CSV upload and download', () => {
  const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body, blob: async () => new Blob(['x']) }) as unknown as Response;
  it('posts text/csv with the token and the file name', async () => {
    const f = jest.fn(async () => ok({ data: { id: 'i1' }, preview: { plan_hash: 'h' } }));
    const r = await uploadCsv('https://api.test/', async () => 'tok', 'my file.csv', 'a,b\n1,2', f as never);
    expect(r.data.id).toBe('i1');
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.test/mail/v1/imports?filename=my+file.csv');
    expect(init.method).toBe('POST');
    expect(init.body).toBe('a,b\n1,2');
    expect(init.headers).toMatchObject({ Authorization: 'Bearer tok', 'Content-Type': 'text/csv' });
  });
  it('says No connection when the network fails, and sign-in ended without a token', async () => {
    await expect(uploadCsv('https://api.test', async () => 'tok', 'a.csv', 'x', (async () => { throw new Error('offline'); }) as never)).rejects.toMatchObject({ code: 'NETWORK', status: 0 });
    await expect(uploadCsv('https://api.test', async () => undefined, 'a.csv', 'x', jest.fn() as never)).rejects.toMatchObject({ code: 'SIGNED_OUT' });
  });
  it('keeps the API reason and status on a refusal', async () => {
    const f = jest.fn(async () => ({ ok: false, status: 413, json: async () => ({ code: 'FILE_TOO_LARGE', message: 'Too big' }) }) as unknown as Response);
    await expect(uploadCsv('https://api.test', async () => 't', 'a.csv', 'x', f as never)).rejects.toMatchObject({ status: 413, code: 'FILE_TOO_LARGE', message: 'Too big (413)' });
  });
  it('fetches the problems file with the token', async () => {
    const f = jest.fn(async () => ok({}));
    await fetchProblems('https://api.test', async () => 'tok', 'i1', f as never);
    expect((f.mock.calls[0] as unknown as [string, RequestInit])[0]).toBe('https://api.test/mail/v1/imports/i1/problems.csv');
  });
});

describe('applyUntilDone', () => {
  const step = (done: boolean): { data: ApplyStep } => ({ data: { import_id: 'i', status: done ? 'applied' : 'applying', done, applied_counts: {}, planned_counts: null, matches_preview: done ? true : null } });
  it('sends the plan hash once, then calls again until done', async () => {
    const apply = jest.fn().mockResolvedValueOnce(step(false)).mockResolvedValueOnce(step(false)).mockResolvedValueOnce(step(true));
    const seen: number[] = [];
    const last = await applyUntilDone({ apply } as never, 'i', 'hash', true, (_s, n) => seen.push(n));
    expect(last.done).toBe(true);
    expect(apply.mock.calls).toEqual([['i', { plan_hash: 'hash', skip_error_rows: true }], ['i', {}], ['i', {}]]);
    expect(seen).toEqual([1, 2, 3]);
  });
  it('stops at the call limit instead of looping for ever', async () => {
    const apply = jest.fn().mockResolvedValue(step(false));
    await applyUntilDone({ apply } as never, 'i', 'h', false, () => {}, 4);
    expect(apply).toHaveBeenCalledTimes(4);
  });
  it('lets an error through (the page shows it and Apply can be pressed again)', async () => {
    const apply = jest.fn().mockRejectedValue(new ApiError('changed (409)', 409, 'PLAN_CHANGED'));
    await expect(applyUntilDone({ apply } as never, 'i', 'h', false, () => {})).rejects.toMatchObject({ code: 'PLAN_CHANGED' });
  });
  it('reads progress from created counts', () => {
    expect(applyProgress({ planned_counts: { people_created: 8, addresses_created: 2 }, applied_counts: { people_created: 5 } })).toBe(0.5);
    expect(applyProgress({ planned_counts: null, applied_counts: {} })).toBeNull();
  });
});

describe('serviceDown (the API is not deployed yet)', () => {
  it('is true for no network, gateway 404 without a code, and 502 to 504', () => {
    expect(serviceDown(new ApiError('x', 0, 'NETWORK'))).toBe(true);
    expect(serviceDown(new ApiError('Not Found (404)', 404))).toBe(true);
    expect(serviceDown(new ApiError('x', 503))).toBe(true);
  });
  it('is false for a real not-found, a forbidden, a validation error and other errors', () => {
    expect(serviceDown(new ApiError('x', 404, 'NOT_FOUND'))).toBe(false);
    expect(serviceDown(new ApiError('x', 403))).toBe(false);
    expect(serviceDown(new ApiError('x', 422, 'UNKNOWN_TEAM'))).toBe(false);
    expect(serviceDown(new Error('x'))).toBe(false);
  });
});

describe('url state', () => {
  it('falls back to safe defaults for unknown values', () => {
    expect(parseTab('nope')).toBe('details');
    expect(parseTab('audit')).toBe('audit');
    expect(parseStatus('x')).toBe('active');
    expect(parsePlayer('adults')).toBe('adults');
  });
  it('builds links with the id and tab', () => {
    expect(personHref('p1')).toBe('/people/view/?id=p1');
    expect(personHref('p1', 'emails')).toBe('/people/view/?id=p1&tab=emails');
    expect(teamHref('t 1')).toBe('/people/teams/view/?id=t+1');
  });
});

describe('words', () => {
  it('has a badge for every address state the API can return', () => {
    for (const s of ['verified', 'unverified', 'removed', 'bounced', 'complained', 'blocked', 'opted_out']) expect(ADDRESS_BADGE).toHaveProperty(s);
  });
  it('turns skip codes and counts into plain words', () => {
    expect(skipText('ROSTER_ALREADY_OPEN')).toBe('Already on the team');
    expect(skipText('SOMETHING_NEW')).toBe('SOMETHING_NEW');
    expect(countLines({ rows_total: 5, people_created: 3, bogus: 9 })).toEqual([['Rows in file', 5], ['New people', 3]]);
  });
  it('builds a segment rule from only the fields filled in', () => {
    expect(ruleFrom({ team_id: ' ', season_id: 's1', age_group: 'U12', role: '' })).toEqual({ season_id: 's1', age_group: 'U12' });
    expect(ruleText({ age_group: 'U12', role: 'coach' })).toBe('Age group U12, Role Coach');
    expect(ruleText({})).toBe('Everyone active');
  });
});

describe('contact fields helpers', () => {
  it('checks phone and email text like the API does', () => {
    for (const ok of ['(406) 555-0123', '406-555-0123', '+14065550123', '1 406 555 0123', '+44 20 7946 0958']) expect(phoneLooksValid(ok)).toBe(true);
    for (const bad of ['555-0123', 'call me', '+0123456789']) expect(phoneLooksValid(bad)).toBe(false);
    expect(emailLooksValid('a@b.co')).toBe(true);
    expect(emailLooksValid('a@b')).toBe(false);
  });
  it('writes a postal address on one line', () => {
    expect(postalLine({ line1: '1 A St', line2: null, city: 'X', region: 'MT', postal_code: '59901', country: 'US' })).toBe('1 A St, X, MT 59901');
    expect(postalLine({ line1: '1 Rue', line2: null, city: 'Paris', region: null, postal_code: '75001', country: 'FR' })).toBe('1 Rue, Paris, 75001, FR');
  });
  it('parses the gender filter and the url tabs', () => {
    expect(parseGender('female')).toBe('female');
    expect(parseGender('x')).toBe('all');
    expect(parseTab('phone')).toBe('phone');
    expect(parseTab('postal')).toBe('postal');
  });
  it('sends gender in the list query only when chosen', async () => {
    const request = jest.fn().mockResolvedValue({ data: [] });
    await peopleApi({ request } as never).people(peopleQuery({ q: null, status: 'all', player: 'all', page: 0, gender: 'none' }));
    expect(request.mock.calls[0][1]).toContain('gender=none');
    await peopleApi({ request } as never).people(peopleQuery({ q: null, status: 'all', player: 'all', page: 0 }));
    expect(request.mock.calls[1][1]).not.toContain('gender');
  });
  it('creates the person, then email and phone, and reports a failed contact without undoing the person', async () => {
    const calls: string[] = [];
    const api = {
      createPerson: jest.fn(async (b: object) => { calls.push('person'); expect(b).not.toHaveProperty('email'); return { data: { id: 'p1' } as never }; }),
      addAddress: jest.fn(async () => { calls.push('email'); throw new ApiError('That is not an email (400)', 400); }),
      addPhone: jest.fn(async () => { calls.push('phone'); return { data: {} as never }; }),
    };
    const r = await createPersonWithContacts(api, { first_name: 'A', last_name: 'B', birth_year: null, is_player: false, gender: null, email: 'x@y.zz', phone: '4065550123' });
    expect(calls).toEqual(['person', 'email', 'phone']);
    expect(r.person.id).toBe('p1');
    expect(r.problems).toEqual(['The email was not saved: That is not an email (400)']);
    const none = await createPersonWithContacts(api, { first_name: 'A', last_name: 'B', birth_year: null, is_player: false });
    expect(none.problems).toEqual([]);
    expect(api.addPhone).toHaveBeenCalledTimes(1);
  });
});
