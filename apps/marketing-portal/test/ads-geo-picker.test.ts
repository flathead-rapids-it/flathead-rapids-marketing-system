import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import GeoPicker from '../components/ads/geo/GeoPicker';
import AddPlaceSheet from '../components/ads/geo/AddPlaceSheet';
import { fixtureResolver, fixtureSupport } from '../components/ads/geo/geoFixtures';
import {
  addRule, decodeGeo, emptyGeo, encodeGeo, geoParams, localProblems, parsePostalCodes, platformBadges, readGeoParams, removeRule, setPresence, toggleMode, worstCase,
} from '../components/ads/geo/geoState';
import { runSearch } from '../components/ads/geo/search';
import type { GeoTargeting, RuleBody } from '../components/ads/geo/types';
import { withParams } from '../lib/deeplink';

const MT: RuleBody = { kind: 'region', label: 'Montana', region: { country: 'US', code: 'MT' } };
const KAL: RuleBody = { kind: 'city', label: 'Kalispell', city: { country: 'US', region: 'MT', name: 'Kalispell' } };
const DMA: RuleBody = { kind: 'dma', label: 'Missoula', dma: { code: '762' } };
const circle = (d: number, lat = 48.192): RuleBody => ({ kind: 'radius', label: `${d} mi around Kalispell`, radius: { lat, lng: -114.3168, distance: d, unit: 'mi' } });
let n = 0;
const id = () => `id-${++n}`;
const build = (...rs: Array<[RuleBody, 'include' | 'exclude']>): GeoTargeting => rs.reduce((g, [b, m]) => {
  const r = addRule(g, b, m, id());
  if (r.error) throw new Error(r.error);
  return r.geo;
}, emptyGeo());

describe('editing rules', () => {
  it('adds, refuses a repeat and a conflict, removes', () => {
    const g = build([MT, 'include']);
    expect(addRule(g, MT, 'include', 'x').error).toMatch(/already in the list/);
    expect(addRule(g, MT, 'exclude', 'x').error).toMatch(/Remove it first/);
    expect(removeRule(g, g.rules[0].id).rules).toHaveLength(0);
  });
  it('refuses a country exclude, a radius outside 1..50 mi and more than 50 rules', () => {
    expect(addRule(emptyGeo(), { kind: 'country', label: 'United States', country: { iso2: 'US' } }, 'exclude', 'a').error).toMatch(/country/);
    expect(addRule(emptyGeo(), circle(0.5), 'include', 'a').error).toMatch(/1 to 50/);
    expect(addRule(emptyGeo(), circle(51), 'include', 'a').error).toMatch(/1 to 50/);
    expect(addRule(emptyGeo(), { kind: 'radius', label: '80 km', radius: { lat: 1, lng: 2, distance: 80, unit: 'km' } }, 'include', 'a').geo.rules).toHaveLength(1);
    let g = emptyGeo();
    for (let i = 0; i < 50; i++) g = addRule(g, circle(1 + (i % 49), 40 + i * 0.1), 'include', `r${i}`).geo;
    expect(g.rules).toHaveLength(50);
    expect(addRule(g, circle(5, 10), 'include', 'z').error).toMatch(/at most 50/);
  });
  it('toggles include/exclude, and never turns a country into an exclude', () => {
    const g = build([MT, 'include']);
    expect(toggleMode(g, g.rules[0].id).geo.rules[0].mode).toBe('exclude');
    const c = build([{ kind: 'country', label: 'United States', country: { iso2: 'US' } }, 'include']);
    expect(toggleMode(c, c.rules[0].id).error).toMatch(/country/);
  });
  it('reports a missing include', () => {
    expect(localProblems(emptyGeo()).map((p) => p.code)).toEqual(['no_include']);
    expect(localProblems(build([MT, 'include'], [KAL, 'exclude']))).toEqual([]);
    expect(localProblems(build([KAL, 'exclude'])).map((p) => p.code)).toEqual(['no_include']);
  });
  it('parses pasted ZIP codes', () => {
    expect(parsePostalCodes('59901, 59901\n59937-1234 abc 123')).toEqual({ codes: ['59901', '59937'], bad: ['abc', '123'] });
  });
});

describe('platform badges and worst case (fixtures)', () => {
  it('a state include is exact everywhere; the default audience is approximated on Google and TikTok', () => {
    const g = build([MT, 'include']);
    const b = Object.fromEntries(platformBadges(fixtureSupport(g)).map((x) => [x.platform, x.fidelity]));
    expect(b).toEqual({ meta_ads: 'exact', google_ads: 'approximated', tiktok_ads: 'approximated' });
    const wide = setPresence(g, 'people_in_or_interested');
    expect(platformBadges(fixtureSupport(wide)).every((x) => x.fidelity === 'exact')).toBe(true);
  });
  it('a metro is approximated on Meta; a radius or ZIP list cannot go to TikTok; a radius exclude cannot go to Google', () => {
    const g = setPresence(build([DMA, 'include'], [circle(10), 'exclude']), 'people_in_or_interested');
    const b = Object.fromEntries(platformBadges(fixtureSupport(g)).map((x) => [x.platform, x]));
    expect(b.meta_ads.fidelity).toBe('approximated');
    expect(b.google_ads.fidelity).toBe('unsupported');
    expect(b.google_ads.reasons.join(' ')).toMatch(/cannot exclude a radius/);
    expect(b.tiktok_ads.fidelity).toBe('unsupported');
  });
  it('worst case: empty, blocked, ad-set split, wider audience', () => {
    expect(worstCase(emptyGeo(), fixtureSupport(emptyGeo())).level).toBe('empty');
    const g = setPresence(build([circle(5, 48.1), 'include'], [circle(6, 48.3), 'include'], [circle(7, 48.5), 'include']), 'people_in_or_interested');
    const w = worstCase(g, fixtureSupport(g));
    expect(w.level).toBe('blocked');
    expect(w.lines.join('\n')).toContain('Cannot be sent to: TikTok');
    expect(w.lines.join('\n')).toContain('Meta makes 3 separate ad sets');
    const ok = setPresence(build([MT, 'include']), 'people_in_or_interested');
    expect(worstCase(ok, fixtureSupport(ok)).level).toBe('warn');
  });
});

describe('URL state', () => {
  it('round trips rules, ids, labels with non-ASCII text, and presence', () => {
    const g = setPresence(build([MT, 'include'], [{ ...KAL, label: 'Kalispell – Flathead “County”' }, 'exclude'], [circle(15), 'include'], [{ kind: 'postal_list', label: '2 ZIP codes', postal_list: { country: 'US', codes: ['59901', '59937'] } }, 'include']), 'people_in_or_interested');
    const s = encodeGeo(g) as string;
    expect(s).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodeGeo(s)).toEqual({ geo: g, unreadable: false });
  });
  it('no rules and the default audience leave the URL clean', () => {
    expect(encodeGeo(emptyGeo())).toBeNull();
    expect(withParams('?id=1', geoParams(emptyGeo(), { add: null, q: '' }))).toBe('?id=1');
  });
  it('keeps the open sheet, its tab and its search text', () => {
    const g = build([MT, 'include']);
    const search = withParams('?id=7&step=2', geoParams(g, { add: 'city', q: 'kal' }));
    const r = readGeoParams(search);
    expect(r.geo).toEqual(g);
    expect(r.ui).toEqual({ add: 'city', q: 'kal' });
    expect(new URLSearchParams(search).get('id')).toBe('7');
    expect(readGeoParams('?gadd=nope&gq=x').ui).toEqual({ add: null, q: '' });
  });
  it('a cut or edited link is reported, not guessed', () => {
    const s = encodeGeo(build([MT, 'include'])) as string;
    expect(decodeGeo(s.slice(0, -6)).unreadable).toBe(true);
    expect(decodeGeo('!!!').unreadable).toBe(true);
    const bad = Buffer.from(JSON.stringify({ v: 1, p: 'a', r: [{ id: 'a', mode: 'include', kind: 'radius', label: 'x', radius: { lat: 'x' } }] })).toString('base64url');
    expect(decodeGeo(bad)).toEqual({ geo: emptyGeo(), unreadable: true });
    expect(decodeGeo(null).unreadable).toBe(false);
  });
});

describe('search states', () => {
  it('idle for short text, none for no hits, ok for hits, error when the resolver fails', async () => {
    const r = fixtureResolver();
    expect(await runSearch(r, { text: 'k', kind: 'city' })).toEqual({ status: 'idle' });
    expect(await runSearch(r, { text: 'zzzz', kind: 'city' })).toEqual({ status: 'none' });
    const ok = await runSearch(r, { text: 'kal', kind: 'city' });
    expect(ok).toMatchObject({ status: 'ok', hits: [{ label: 'Kalispell' }] });
    expect(await runSearch(r, { text: 'fail', kind: 'city' })).toMatchObject({ status: 'error' });
  });
  it('an aborted search is ignored', async () => {
    const ac = new AbortController();
    const p = runSearch(fixtureResolver(5), { text: 'kal', kind: 'city' }, ac.signal);
    ac.abort();
    expect(await p).toBeNull();
  });
  it('a radius center search offers cities', async () => {
    expect(await runSearch(fixtureResolver(), { text: 'whit', kind: 'radius' })).toMatchObject({ status: 'ok', hits: [{ label: 'Whitefish', center: { lat: 48.4111 } }] });
  });
});

describe('markup', () => {
  const props = (g: GeoTargeting, extra = {}) => ({ value: g, onChange: () => undefined, ui: { add: null, q: '' }, onUiChange: () => undefined, resolver: fixtureResolver(), support: fixtureSupport, ...extra });

  it('empty state explains what to do and shows no platform numbers', () => {
    const h = renderToStaticMarkup(createElement(GeoPicker, props(emptyGeo())));
    expect(h).toContain('No places yet.');
    expect(h).toContain('Add place');
    expect(h).toContain('Add a place to see what each platform can do.');
  });
  it('rows show mode in words and icon, the ID chip with copy, and 44 px targets', () => {
    const g = build([MT, 'include'], [KAL, 'exclude']);
    const h = renderToStaticMarkup(createElement(GeoPicker, props(g)));
    expect(h).toContain('Include');
    expect(h).toContain('Not these');
    expect(h).toContain('⊘');
    expect(h).toContain(`aria-label="Copy Place ID ${g.rules[0].id}"`);
    expect(h).toContain('aria-label="Remove Montana"');
    expect(h).toContain('min-h-11');
    expect(h).toContain('Platform check');
    expect(h).toContain('Worst case');
    expect(h).not.toContain('max-w-');
  });
  it('a link that could not be read says so; checking shows a spinner', () => {
    const h = renderToStaticMarkup(createElement(GeoPicker, props(emptyGeo(), { unreadable: true, checking: true })));
    expect(h).toContain('could not be read');
    expect(h).toContain('Checking the platforms…');
    expect(h).toContain('animate-spin');
  });
  it('the sheet is a labelled modal dialog with tabs, a labelled search box and a loading state', () => {
    const h = renderToStaticMarkup(createElement(AddPlaceSheet, { kind: 'city', q: 'kal', onKind: () => undefined, onQ: () => undefined, onClose: () => undefined, onAdd: () => undefined, resolver: fixtureResolver(), initial: { status: 'loading' } }));
    expect(h).toContain('role="dialog"');
    expect(h).toContain('aria-modal="true"');
    expect(h).toContain('role="tablist"');
    expect(h).toContain('for="geo-q"');
    expect(h).toContain('Searching…');
    const none = renderToStaticMarkup(createElement(AddPlaceSheet, { kind: 'city', q: 'zzz', onKind: () => undefined, onQ: () => undefined, onClose: () => undefined, onAdd: () => undefined, resolver: fixtureResolver(), initial: { status: 'none' } }));
    expect(none).toContain('No place matches');
    const zip = renderToStaticMarkup(createElement(AddPlaceSheet, { kind: 'postal_list', q: '', onKind: () => undefined, onQ: () => undefined, onClose: () => undefined, onAdd: () => undefined, resolver: fixtureResolver() }));
    expect(zip).toContain('ZIP codes (United States)');
  });
});
