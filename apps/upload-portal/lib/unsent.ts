// Files cannot be kept across a reload, but their names and sizes can. After a
// reload the page uses this list to say which files were not sent.

const KEY = 'frys-upload-unsent-v1';
const MAX = 200;

export type UnsentFile = { name: string; size: number };
type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export function saveUnsent(storage: Store | undefined, list: UnsentFile[]): void {
  try {
    if (list.length === 0) storage?.removeItem(KEY);
    else storage?.setItem(KEY, JSON.stringify(list.slice(0, MAX)));
  } catch {
    // Private mode or full storage: the page just cannot list them after a reload.
  }
}

export function loadUnsent(storage: Store | undefined): UnsentFile[] {
  try {
    const raw = storage?.getItem(KEY);
    if (!raw) return [];
    return (JSON.parse(raw) as unknown[]).filter(
      (f): f is UnsentFile => !!f && typeof (f as UnsentFile).name === 'string' && typeof (f as UnsentFile).size === 'number'
    );
  } catch {
    return [];
  }
}

export const clearUnsent = (storage: Store | undefined) => saveUnsent(storage, []);
