import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expandPeople, facesApi, facesHref, libraryHref, pageParam } from '../lib/faces-api';
import { TABS, parseTab } from '../lib/people-api';

jest.mock('../components/Shell', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => children,
  useApi: () => ({ request: () => new Promise(() => {}) }),
}));
jest.mock('../components/AuthProvider', () => ({ API_URL: 'https://api.test', useAuth: () => ({ getToken: async () => 'tok' }) }));

const A = '7a2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e61';
const B = '7a2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e62';
const OLD = '7a2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e63';

describe('People page Photos', () => {
  it('calls the photos and ids routes with a page offset', async () => {
    const calls: string[] = [];
    const api = facesApi({ request: (async (m: string, p: string) => (calls.push(`${m} ${p}`), { data: {} })) as never });
    await api.personPhotos(A);
    await api.personPhotos(A, 60);
    await api.personIds(A);
    expect(calls).toEqual([`GET /studio/v1/face-people/${A}/photos`, `GET /studio/v1/face-people/${A}/photos?offset=60`, `GET /studio/v1/face-people/${A}/ids`]);
  });

  it('page, links and the Photos tab', () => {
    expect([pageParam(null), pageParam('2'), pageParam('-4'), pageParam('x')]).toEqual([0, 2, 0, 0]);
    expect(facesHref(A)).toBe(`/faces/?tab=named&person=${A}`);
    expect(libraryHref({ asset_id: 'a1', video: null })).toBe('/library/?asset=a1');
    expect(libraryHref({ asset_id: 'v1', video: { frame_ms: 12500, first_ms: 3000, last_ms: 9000 } })).toBe('/library/?asset=v1&t=12');
    expect(TABS).toContain('photos');
    expect(parseTab('photos')).toBe('photos');
  });

  it('the panel renders its heading and the Open in Faces link', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const Panel = require('../components/people/PersonPhotos').PersonPhotosPanel;
    const html = renderToStaticMarkup(createElement(Panel, { personId: A }));
    expect(html).toContain('Photos');
    expect(html).toContain(`href="/faces/?tab=named&amp;person=${A}"`);
  });
});

describe('Library Person filter follows People merges', () => {
  it('sends each picked person plus the merged-in ids, once, from the server list; caches per person', async () => {
    let n = 0;
    const api = { personIds: async (id: string) => (n++, { data: { ids: id === A ? [OLD] : [] } }) };
    const cache = new Map<string, string[]>();
    expect((await expandPeople(api, [A, B], cache)).sort()).toEqual([A, B, OLD].sort());
    await expandPeople(api, [A], cache);
    expect(n).toBe(2);
  });

  it('fails instead of sending half a list, and caps at 100 ids', async () => {
    await expect(expandPeople({ personIds: async () => { throw new Error('down'); } }, [A])).rejects.toThrow('down');
    const many = Array.from({ length: 150 }, (_, i) => `7a2b8c1e-5d4a-4e9b-9c7a-${String(i).padStart(12, '0')}`);
    expect(await expandPeople({ personIds: async () => ({ data: { ids: [] } }) }, many)).toHaveLength(100);
  });
});
