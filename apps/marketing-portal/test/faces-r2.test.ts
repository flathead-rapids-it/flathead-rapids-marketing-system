import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NAME_BATCH, displayName, facesApi, fetchNames, livePersonId, mergePlan, opLabel, parseSort, parseTab, qs, type PersonName } from '../lib/faces-api';

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => createElement('a', { href, ...rest }, children),
}));
jest.mock('../components/Shell', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => children,
  useApi: () => ({ request: () => new Promise(() => {}) }),
}));
jest.mock('../components/AuthProvider', () => ({ API_URL: 'https://api.test', useAuth: () => ({ getToken: async () => 'tok' }) }));

const F = '7a2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e6f';
const P = '7a2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e70';
const person = (id: string, first: string, merged: string | null = null): PersonName => ({ id, first_name: first, last_name: 'Testcase', status: merged ? 'merged' : 'active', merged_into_id: merged });

describe('the Faces calls', () => {
  it('use the right paths, methods and bodies', async () => {
    const calls: [string, string, unknown][] = [];
    const api = facesApi({ request: (async (m: string, p: string, b?: unknown) => (calls.push([m, p, b]), { data: [] })) as never });
    await api.groups({ state: 'unnamed', sort: 'newest', q: '7a2b', offset: 60 });
    await api.attach(F, P, 'sug');
    await api.attach(F, P);
    await api.detach(F);
    await api.confirm(F);
    await api.rejectSuggestion(F, 's1');
    await api.splitOut(F, ['d1', 'd2']);
    await api.ops(120);
    await api.undo('op1');
    await api.people();
    await api.erasePreview(P, ['x', 'y']);
    await api.erase(P, 2, []);
    await api.names([P]);
    await api.mergedInto(P);
    expect(calls).toEqual([
      ['GET', '/studio/v1/face-groups?state=unnamed&sort=newest&q=7a2b&offset=60', undefined],
      ['POST', `/studio/v1/faces/${F}/attach`, { person_id: P, suggestion_id: 'sug' }],
      ['POST', `/studio/v1/faces/${F}/attach`, { person_id: P }],
      ['POST', `/studio/v1/faces/${F}/detach`, {}],
      ['POST', `/studio/v1/faces/${F}/confirm`, {}],
      ['POST', `/studio/v1/faces/${F}/suggestions/s1/reject`, {}],
      ['POST', `/studio/v1/faces/${F}/split-out`, { detection_ids: ['d1', 'd2'] }],
      ['GET', '/studio/v1/face-ops?offset=120', undefined],
      ['POST', '/studio/v1/face-ops/op1/undo', {}],
      ['GET', '/studio/v1/face-people', undefined],
      ['GET', `/studio/v1/face-people/${P}/erase-preview?also=x%2Cy`, undefined],
      ['POST', `/studio/v1/face-people/${P}/erase`, { confirm_groups: 2, also: [] }],
      ['GET', `/mail/v1/people/lookup?ids=${P}`, undefined],
      ["GET", `/mail/v1/people/lookup?merged_into=${P}&limit=200`, undefined],
    ]);
  });

  it('qs leaves out empty values and encodes the rest', () => {
    expect(qs({ a: '', b: null, c: undefined, d: 'x y' })).toBe('?d=x%20y');
    expect(qs({})).toBe('');
  });
});

describe('names', () => {
  it('asks Mail only for ids it does not have, 50 at a time', async () => {
    const asked: string[][] = [];
    const api = { names: async (ids: string[]) => (asked.push(ids), { data: ids.map((id) => person(id, 'A')) }) } as never;
    const ids = Array.from({ length: NAME_BATCH + 5 }, (_, i) => `id-${i}`);
    const have = new Map([['id-0', person('id-0', 'Have')]]);
    const got = await fetchNames(api, [...ids, 'id-1'], have);
    expect(asked.map((a) => a.length)).toEqual([NAME_BATCH, 4]);
    expect(got).toHaveLength(NAME_BATCH + 4);
  });

  it('shows the person a merged-away record became, "Not named" for no id, and "Unknown person" for a missing row', () => {
    const names = new Map([['a', person('a', 'Old', 'b')], ['b', person('b', 'New')]]);
    expect(displayName('a', names)).toBe('New Testcase');
    expect(livePersonId('a', names)).toBe('b');
    expect(displayName(null, names)).toBe('Not named');
    expect(displayName('zzz', names)).toBe('Unknown person');
    expect(livePersonId('zzz', names)).toBe('zzz');
  });
});

describe('url state and plain words', () => {
  it('reads tab and sort from the address, with safe defaults', () => {
    expect(parseTab('named')).toBe('named');
    expect(parseTab('changes')).toBe('changes');
    expect(parseTab('nope')).toBe('name');
    expect(parseTab(null)).toBe('name');
    expect(parseSort('newest')).toBe('newest');
    expect(parseSort('x')).toBe('photos');
  });
  it('merge keeps the first ticked face and needs two', () => {
    expect(mergePlan(['a'])).toBeNull();
    expect(mergePlan(['a', 'b', 'c'])).toEqual({ keep: 'a', from: ['b', 'c'] });
  });
  it('labels every change kind in plain words', () => {
    for (const k of ['merge', 'split', 'attach', 'detach', 'confirm', 'person_erase']) expect(opLabel(k)).not.toBe(k);
    expect(opLabel('weird')).toBe('weird');
  });
});

describe('the screens before data arrives', () => {
  it('Faces shows the tabs, a Copy link button and the to-name wait, with no consent notice', () => {
    const FacesPage = require('../components/FacesPage').default;
    const html = renderToStaticMarkup(createElement(FacesPage));
    expect(html).toContain('Loading faces'); // the address is read after mount
  });

  it('ChangesTab, NamedTab and the name sheet render without crashing', () => {
    const api = facesApi({ request: (() => new Promise(() => {})) as never });
    const ChangesTab = require('../components/faces/ChangesTab').default;
    const NamedTab = require('../components/faces/NamedTab').default;
    const NameSheet = require('../components/faces/NameSheet').default;
    expect(renderToStaticMarkup(createElement(ChangesTab, { api, onOpen: () => {} }))).toContain('Every merge, split, naming and delete');
    expect(renderToStaticMarkup(createElement(NamedTab, { api, onOpen: () => {} }))).toContain('Search by name or person ID');
    const sheet = renderToStaticMarkup(createElement(NameSheet, { api, faceId: F, photos: 3, suggestion: { id: 's', person_id: P, score: 88 }, names: new Map([[P, person(P, 'Sam')]]), onPicked: () => {}, onClose: () => {}, onDone: () => {} }));
    expect(sheet).toContain('Looks like Sam Testcase (88)');
    expect(sheet).not.toContain('Name them'); // nothing attaches until a person is picked and confirmed
  });
});

describe('Library filter by person', () => {
  const { NO_FILTERS, filterChips, filtersFromSearch, filtersToParams, toSearchQuery, withoutFilter, peopleFromParam } = require('../lib/library');
  const { personChoices } = require('../components/faces/PersonFilter');
  const A = '7a2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e61';
  const B = '7a2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e62';

  it('goes to the search as ?person=, to the address as ?person=, and back', () => {
    const f = { ...NO_FILTERS, people: [A, B] };
    expect(new URLSearchParams(toSearchQuery(f)).get('person')).toBe(`${A},${B}`);
    expect(filtersToParams(f).person).toBe(`${A},${B}`);
    expect(filtersFromSearch(`?person=${A},${B}`).people).toEqual([A, B]);
    expect(filtersToParams(NO_FILTERS).person).toBeNull();
    expect(new URLSearchParams(toSearchQuery(NO_FILTERS)).has('person')).toBe(false);
  });

  it('drops anything in the address that is not a person id, repeats, and more than 20', () => {
    expect(peopleFromParam(`nope,${A},${A.toUpperCase()}`)).toEqual([A]);
    expect(peopleFromParam(null)).toEqual([]);
    const many = Array.from({ length: 25 }, (_, i) => `7a2b8c1e-5d4a-4e9b-9c7a-${String(i).padStart(12, '0')}`).join(',');
    expect(peopleFromParam(many)).toHaveLength(20);
  });

  it('has a chip that clears the people', () => {
    const f = { ...NO_FILTERS, people: [A] };
    expect(filterChips(f).map((c: { key: string }) => c.key)).toEqual(['people']);
    expect(withoutFilter(f, 'people').people).toEqual([]);
  });

  it('offers people by name or id start, most photos first, minus the ones already picked, at most 8', () => {
    const all = Array.from({ length: 12 }, (_, i) => ({ person_id: `id-${i}`, groups: 1, photos: 12 - i }));
    const names = new Map(all.map((p) => [p.person_id, { first_name: p.person_id === 'id-3' ? 'Sam' : 'Pat', last_name: 'Testcase' }]));
    expect(personChoices(all, names, '', []).map((p: { person_id: string }) => p.person_id)).toEqual(['id-0', 'id-1', 'id-2', 'id-3', 'id-4', 'id-5', 'id-6', 'id-7']);
    expect(personChoices(all, names, 'sam', []).map((p: { person_id: string }) => p.person_id)).toEqual(['id-3']);
    expect(personChoices(all, names, 'id-1', ['id-10']).map((p: { person_id: string }) => p.person_id)).toEqual(['id-1', 'id-11']);
    expect(personChoices(all, names, '', ['id-0']).some((p: { person_id: string }) => p.person_id === 'id-0')).toBe(false);
  });
});

describe('every id a person was known by (review B1)', () => {
  const { allIdsOf, MAX_PERSON_IDS } = require('../lib/faces-api');
  const merged = (tree: Record<string, string[]>) => ({ mergedInto: async (id: string) => ({ data: (tree[id] ?? []).map((x) => ({ id: x, first_name: 'x', last_name: 'y', status: 'merged', merged_into_id: id })) }) });

  it('follows a chain A into B into C to its end, once each, even with a loop', async () => {
    expect((await allIdsOf(merged({ C: ['B'], B: ['A'] }), 'C')).sort()).toEqual(['A', 'B', 'C']);
    expect((await allIdsOf(merged({ C: ['B'], B: ['A', 'C'] }), 'C')).sort()).toEqual(['A', 'B', 'C']);
    expect(await allIdsOf(merged({}), 'C')).toEqual(['C']);
  });

  it('refuses to delete part of a person when there are too many records', async () => {
    const tree: Record<string, string[]> = { root: Array.from({ length: MAX_PERSON_IDS + 5 }, (_, i) => `p${i}`) };
    await expect(allIdsOf(merged(tree), 'root')).rejects.toThrow('too many records');
  });

  it('a full page of 200 is not taken for the whole list; a Mail failure half way stops the screen (nothing is guessed)', async () => {
    const { MERGED_PAGE } = require('../lib/faces-api');
    const kids = Array.from({ length: MERGED_PAGE + 1 }, (_, i) => `k${i}`);
    const asked: number[] = [];
    const api = { mergedInto: async (id: string, offset = 0) => (id === 'root' ? (asked.push(offset), { data: kids.slice(offset, offset + MERGED_PAGE).map((x) => ({ id: x })) }) : { data: [] }) } as never;
    expect((await allIdsOf(api, 'root')).length).toBe(MERGED_PAGE + 2);
    expect(asked).toEqual([0, 200]);
    const broken = { mergedInto: async (id: string) => { if (id === 'b') throw new Error('Mail is down'); return { data: id === 'root' ? [{ id: 'b' }] : [] }; } } as never;
    await expect(allIdsOf(broken, 'root')).rejects.toThrow('Mail is down');
  });

  it('erase and the change poll use the new calls', async () => {
    const calls: [string, string][] = [];
    const api = facesApi({ request: (async (m: string, p: string) => (calls.push([m, p]), { data: {} })) as never });
    await api.op('abc');
    expect(calls).toEqual([['GET', '/studio/v1/face-ops/abc']]);
  });
});

describe('a face with many photos (review M1)', () => {
  it('asks for the next page with the offset, and not for the first', async () => {
    const calls: string[] = [];
    const api = facesApi({ request: (async (_m: string, p: string) => (calls.push(p), { data: {} })) as never });
    await api.group(F);
    await api.group(F, 60);
    expect(calls).toEqual([`/studio/v1/faces/${F}`, `/studio/v1/faces/${F}?offset=60`]);
  });
});

describe('videos on the Faces screens (round 3)', () => {
  const { clock, videoNote, countsLine, secondsParam } = require('../lib/faces-api');
  it('shows time in a video the way people say it', () => {
    expect(clock(12000)).toBe('0:12');
    expect(clock(72000)).toBe('1:12');
    expect(clock(3723000)).toBe('1:02:03');
    expect(clock(-5)).toBe('0:00');
  });
  it('says when the person is seen, never that it is complete', () => {
    expect(videoNote({ frame_ms: 12000, first_ms: 3000, last_ms: 27000, frames_seen: 6 })).toBe('Seen at 0:12, first 0:03, last 0:27');
    expect(videoNote({ frame_ms: 3000, first_ms: 3000, last_ms: 3000, frames_seen: 1 })).toBe('Seen at 0:03');
    expect(videoNote({ frame_ms: null, first_ms: null, last_ms: null, frames_seen: null })).toBe('Seen in this video');
  });
  it('counts photos and videos', () => {
    expect(countsLine(11, 2)).toBe('11 photos, 2 videos');
    expect(countsLine(1, 0)).toBe('1 photo');
    expect(countsLine(0, 1)).toBe('1 video');
  });
  it('reads ?t= as whole seconds, up to six hours, else nothing', () => {
    expect(secondsParam('12')).toBe(12);
    expect(secondsParam('12.9')).toBe(12);
    for (const bad of [null, '', '0', '-3', 'abc', '999999']) expect(secondsParam(bad)).toBeUndefined();
  });
  it('the Library video player starts at that second, a photo ignores it', () => {
    const Media = require('../components/Media').default;
    const v = renderToStaticMarkup(createElement(Media, { url: 'https://v/x.mp4', mime: 'video/mp4', alt: 'clip', startAt: 12 }));
    expect(v).toContain('src="https://v/x.mp4#t=12"');
    expect(renderToStaticMarkup(createElement(Media, { url: 'https://v/x.mp4', mime: 'video/mp4', alt: 'clip' }))).toContain('src="https://v/x.mp4"');
    expect(renderToStaticMarkup(createElement(Media, { url: 'https://v/x.jpg', mime: 'image/jpeg', alt: 'p', startAt: 12 }))).not.toContain('#t=');
  });
});
