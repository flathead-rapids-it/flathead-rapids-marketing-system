import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createApi } from '../lib/api';
import FaceChips from '../components/FaceChips';
import FaceMerge from '../components/FaceMerge';

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => createElement('a', { href, ...rest }, children),
}));

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;
const F = '7a2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e6f';

describe('face API calls', () => {
  it('call the Studio face routes, and delete uses DELETE', async () => {
    const f = jest.fn().mockResolvedValue(ok({ data: [] }));
    const api = createApi('https://a', async () => 't', f);
    await api.faces();
    await api.face(F);
    await api.assetFaces('a b');
    await api.deleteFace(F);
    expect(f.mock.calls.map((c) => [c[1].method, c[0]])).toEqual([
      ['GET', 'https://a/studio/v1/faces'],
      ['GET', `https://a/studio/v1/faces/${F}`],
      ['GET', 'https://a/studio/v1/assets/a%20b/faces'],
      ['DELETE', `https://a/studio/v1/faces/${F}`],
    ]);
  });
});

describe('FaceChips', () => {
  it('shows a heading and a waiting line before the faces arrive', () => {
    const html = renderToStaticMarkup(createElement(FaceChips, { assetId: F, api: {} as never }));
    expect(html).toContain('Faces');
    expect(html).toContain('Looking for faces');
  });
});

describe('merge and split API calls', () => {
  it('post to the Studio merge, undo and split routes', async () => {
    const f = jest.fn().mockResolvedValue(ok({ data: {} }));
    const api = createApi('https://a', async () => 't', f);
    await api.mergeFace(F, 'other');
    await api.undoFaceMerge(F);
    await api.splitFace(F, 'asset');
    expect(f.mock.calls.map((c) => [c[1].method, c[0], c[1].body])).toEqual([
      ['POST', `https://a/studio/v1/faces/${F}/merge`, JSON.stringify({ from: 'other' })],
      ['POST', `https://a/studio/v1/faces/${F}/merge/undo`, undefined],
      ['POST', `https://a/studio/v1/faces/${F}/split`, JSON.stringify({ asset_id: 'asset' })],
    ]);
  });
});

describe('FaceMerge', () => {
  it('starts as one button, so nothing merges by accident', () => {
    const html = renderToStaticMarkup(createElement(FaceMerge, { api: {} as never, id: F, photoCount: 2, onMerged: () => {} }));
    expect(html).toContain('Merge another face into this one');
    expect(html).not.toContain('Yes, merge');
  });
});
