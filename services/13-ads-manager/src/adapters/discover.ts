// Finds the adapter folders: every sub-folder of src/adapters/ (or dist/adapters/) whose name does not start
// with "_" or ".", and that has an index with an exported `createAdapter()`.
//
// This is the dev/test/tsc version. The Lambda bundle has no folder to read, so scripts/package-lambda.mjs
// replaces THIS FILE (and only this file) with static requires of the same folders. Keep the exports as they are.
import fs from 'node:fs';
import path from 'node:path';

export interface AdapterModule { name: string; mod: unknown }

export function adapterFolders(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith('_') && !e.name.startsWith('.'))
    .map((e) => e.name)
    .sort();
}

export function loadAdapterModules(dir: string = __dirname): AdapterModule[] {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  return adapterFolders(dir).map((name) => ({ name, mod: require(path.join(dir, name)) }));
}
