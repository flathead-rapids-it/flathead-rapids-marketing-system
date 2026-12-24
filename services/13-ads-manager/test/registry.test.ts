// The adapter registry: folder discovery, its errors, and the ads-core testkit subpath import.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FakeAdsAdapter } from '@frys/ads-core';
import { runAdsAdapterContract, samplePlan } from '@frys/ads-core/testkit';
import { buildRegistry, discoverAdapters } from '../src/adapters/index';
import { adapterFolders, loadAdapterModules } from '../src/adapters/discover';

const fake = (platform: any = 'meta_ads') => ({ createAdapter: () => new FakeAdsAdapter({ platform, channels: ['facebook'] }) });

describe('buildRegistry', () => {
  it('registers by platform', () => {
    const r = buildRegistry([{ name: 'a', mod: fake('meta_ads') }, { name: 'b', mod: fake('google_ads') }]);
    expect(r.list().map((a) => a.platform)).toEqual(['meta_ads', 'google_ads']);
    expect(r.get('google_ads')?.platform).toBe('google_ads');
    expect(r.get('x_ads')).toBeUndefined();
  });
  it('refuses a folder with no createAdapter, an unknown platform, or a duplicate platform', () => {
    expect(() => buildRegistry([{ name: 'a', mod: {} }])).toThrow('adapters/a: index must export createAdapter()');
    expect(() => buildRegistry([{ name: 'a', mod: fake('myspace') }])).toThrow('unknown platform "myspace"');
    expect(() => buildRegistry([{ name: 'a', mod: fake() }, { name: 'b', mod: fake() }])).toThrow('already registered');
  });
});

describe('folder discovery', () => {
  it('registers every adapter folder in the real tree, one per platform', () => {
    const platforms = discoverAdapters().list().map((a) => a.platform);
    expect(new Set(platforms).size).toBe(platforms.length);
    expect(platforms).toContain('x_ads');
    expect(platforms).toContain('tiktok_ads');
    expect(platforms).toContain('amazon_ads');
    expect(platforms).toContain('meta_ads');
  });

  it('loads each folder with an index, skips _ and . folders and plain files', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ads-adapters-'));
    for (const n of ['zeta', 'alpha', '_example', '.hidden']) {
      fs.mkdirSync(path.join(dir, n));
      fs.writeFileSync(path.join(dir, n, 'index.js'), `exports.createAdapter = () => ({ platform: '${n}' });`);
    }
    fs.writeFileSync(path.join(dir, 'index.js'), '');
    expect(adapterFolders(dir)).toEqual(['alpha', 'zeta']);
    expect(loadAdapterModules(dir).map((m) => m.name)).toEqual(['alpha', 'zeta']);
    expect(adapterFolders(path.join(dir, 'missing'))).toEqual([]);
    fs.rmSync(dir, { recursive: true });
  });
});

// Also proves `@frys/ads-core/testkit` resolves from another workspace (jest and tsc).
describe('contract kit from this workspace', () => {
  runAdsAdapterContract('meta_ads', {
    make: () => ({ adapter: new FakeAdsAdapter({ platform: 'meta_ads', channels: ['facebook'] }), fetch: (async () => new Response('{}')) as typeof fetch }),
    plan: samplePlan({ platform: 'meta_ads', channels: ['facebook'] }),
  });
});
