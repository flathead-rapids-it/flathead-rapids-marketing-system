import { applyUntilDone, countRows, CHANGE_LABELS, previewUntilDone, uploadGotsport, type GsStep } from '../lib/gotsport-api';

const step = (done: boolean): { data: GsStep } => ({ data: { import_id: 'x', status: done ? 'applied' : 'applying', done } });

describe('gotsport api helpers', () => {
  it('previewUntilDone calls again until the API says done', async () => {
    const answers = [step(false), step(false), step(true)];
    const preview = jest.fn(async () => answers.shift()!);
    const seen: number[] = [];
    const last = await previewUntilDone({ preview } as any, 'x', (_s, n) => seen.push(n));
    expect(last.done).toBe(true);
    expect(preview).toHaveBeenCalledTimes(3);
    expect(seen).toEqual([1, 2, 3]);
  });
  it('applyUntilDone sends the preview hash on the first call only', async () => {
    const answers = [step(false), step(true)];
    const apply = jest.fn(async (_id: string, _b: object) => answers.shift()!);
    await applyUntilDone({ apply } as any, 'x', 'hash1');
    expect(apply.mock.calls.map((c) => c[1])).toEqual([{ preview_hash: 'hash1' }, {}]);
  });
  it('leaves zero counts out and names the rest in plain words', () => {
    expect(countRows({ people_new: 3, teams_new: 0 }, CHANGE_LABELS)).toEqual([['New people', 3]]);
  });
  it('uploads the CSV with the season and the token, and renews the token once after a 401', async () => {
    const getToken = jest.fn(async (fresh?: boolean) => (fresh ? 'new' : 'old'));
    const doFetch = jest.fn()
      .mockResolvedValueOnce({ ok: false, status: 401, json: async () => ({}) })
      .mockResolvedValueOnce({ ok: true, status: 201, json: async () => ({ data: { id: 'run1' } }) });
    const r = await uploadGotsport('https://api.example.org/', getToken, 's1', 'players.csv', 'a,b', doFetch as any);
    expect(r.id).toBe('run1');
    expect(doFetch.mock.calls[0][0]).toBe('https://api.example.org/mail/v1/gotsport/imports?season_id=s1&filename=players.csv');
    expect(doFetch.mock.calls[1][1].headers.Authorization).toBe('Bearer new');
  });
});

describe('merge helpers', () => {
  const p = (o: Record<string, unknown>) => ({ first_name: 'A', last_name: 'B', gender: null, birth_date: null, ...o }) as any;
  it('keeps the per-field answers in the URL and drops what it does not know', async () => {
    const { encodeChoices, decodeChoices } = await import('../lib/gotsport-api');
    expect(encodeChoices({})).toBeNull();
    expect(encodeChoices({ gender: 'other', first_name: 'survivor' })).toBe('first_name:survivor,gender:other');
    expect(decodeChoices('first_name:survivor,gender:other,notes:other,last_name:both')).toEqual({ first_name: 'survivor', gender: 'other' });
    expect(decodeChoices(null)).toEqual({});
  });
  it('lists only the fields where both have a different value', async () => {
    const { conflictFields } = await import('../lib/gotsport-api');
    expect(conflictFields(p({ first_name: 'Josh', gender: 'male' }), p({ first_name: 'Joshua', gender: null, birth_date: '2000-01-01' }))).toEqual(['first_name']);
    expect(conflictFields(p({ first_name: 'Pat' }), p({ first_name: 'pat' }))).toEqual([]);
  });
});
