// Remembers which files this browser already sent, so picking the same 500
// photos again after a crash does not upload them twice.

const KEY = 'frys-upload-sent-v1';
const MAX_ENTRIES = 3000;

export type KeyValueStore = Pick<Storage, 'getItem' | 'setItem'>;

export const fileKey = (f: { name: string; size: number; lastModified: number }) => `${f.name}|${f.size}|${f.lastModified}`;

export function createSentStore(storage: KeyValueStore | undefined) {
  let keys: string[] = [];
  try {
    const raw = storage?.getItem(KEY);
    if (raw) keys = JSON.parse(raw).filter((k: unknown) => typeof k === 'string');
  } catch {
    keys = [];
  }
  const set = new Set(keys);
  return {
    has: (key: string) => set.has(key),
    add(key: string) {
      if (set.has(key)) return;
      set.add(key);
      keys.push(key);
      if (keys.length > MAX_ENTRIES) set.delete(keys.shift()!);
      try {
        storage?.setItem(KEY, JSON.stringify(keys));
      } catch {
        // Private mode or full storage: duplicate skipping just stops working.
      }
    },
  };
}
