// Adapter registry. A platform slice (B1, B2, ...) adds ONE folder here and edits no other file:
//   src/adapters/<name>/index.ts   exports  createAdapter(): AdsAdapter
// Folders starting with "_" are ignored. Two folders for one platform is an error at start-up.
import { AD_PLATFORMS, type AdPlatform, type AdsAdapter } from '@frys/ads-core';
import { loadAdapterModules, type AdapterModule } from './discover.js';

export interface AdapterRegistry {
  list(): AdsAdapter[];
  get(platform: string): AdsAdapter | undefined;
}

export function buildRegistry(modules: AdapterModule[]): AdapterRegistry {
  const byPlatform = new Map<AdPlatform, AdsAdapter>();
  for (const { name, mod } of modules) {
    const make = (mod as { createAdapter?: unknown } | null)?.createAdapter;
    if (typeof make !== 'function') throw new Error(`adapters/${name}: index must export createAdapter()`);
    const adapter = make() as AdsAdapter;
    if (!adapter || !(AD_PLATFORMS as readonly string[]).includes(adapter.platform)) {
      throw new Error(`adapters/${name}: createAdapter() returned an unknown platform "${String(adapter?.platform)}"`);
    }
    if (byPlatform.has(adapter.platform)) throw new Error(`adapters/${name}: platform ${adapter.platform} is already registered`);
    byPlatform.set(adapter.platform, adapter);
  }
  return {
    list: () => [...byPlatform.values()],
    get: (platform) => byPlatform.get(platform as AdPlatform),
  };
}

/** The registry for this build: every adapter folder next to this file. */
export function discoverAdapters(): AdapterRegistry {
  return buildRegistry(loadAdapterModules());
}
