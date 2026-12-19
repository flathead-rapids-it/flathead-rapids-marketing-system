import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';

const read = (f: string) => readFileSync(join(__dirname, '..', f), 'utf8');

type W = { location: { search: string }; sessionStorage: { getItem: (k: string) => string | null; setItem: (k: string, v: string) => void } };
function load(flag: string | undefined, search: string, stored?: string) {
  const store: Record<string, string> = stored ? { harness_role: stored } : {};
  (globalThis as unknown as { window: W }).window = { location: { search }, sessionStorage: { getItem: (k) => store[k] ?? null, setItem: (k, v) => void (store[k] = v) } };
  if (flag === undefined) delete process.env.NEXT_PUBLIC_HARNESS_ROLE;
  else process.env.NEXT_PUBLIC_HARNESS_ROLE = flag;
  let fn!: (roles: string[]) => boolean;
  jest.isolateModules(() => {
    fn = require('../lib/harnessRole').harnessReader;
  });
  return fn;
}
afterEach(() => {
  delete (globalThis as unknown as { window?: W }).window;
  delete process.env.NEXT_PUBLIC_HARNESS_ROLE;
});

describe('harness-only reader switch', () => {
  it('is off in a normal build, even with ?role=reader or a stored value', () => {
    expect(load(undefined, '?role=reader')(['volunteer'])).toBe(false);
    expect(load('0', '?role=reader')(['volunteer'])).toBe(false);
    expect(load(undefined, '', 'reader')(['volunteer'])).toBe(false);
  });
  it('is on only in a harness build, for a volunteer, after ?role=reader', () => {
    expect(load('1', '')(['volunteer'])).toBe(false);
    expect(load('1', '?role=reader')(['volunteer'])).toBe(true);
    expect(load('1', '', 'reader')(['volunteer'])).toBe(true);
  });
  it('never lets in someone with no role, or lifts a manager', () => {
    expect(load('1', '?role=reader')([])).toBe(false);
    expect(load('1', '?role=reader')(['marketing_manager'])).toBe(false);
  });
  it('is not set by any workflow, so a deploy cannot ship it', () => {
    const dir = join(__dirname, '..', '..', '..', '.github', 'workflows');
    for (const f of readdirSync(dir)) expect(readFileSync(join(dir, f), 'utf8')).not.toContain('HARNESS_ROLE');
  });
  it('is read only by the shell gate', () => {
    expect(read('components/Shell.tsx')).toContain('harnessReader(rolesOf(account))');
  });
});

describe('Reel page for a person who may only look', () => {
  const s = read('components/ReelDetail.tsx');
  it('uses the same role check as the Objective screens', () => {
    expect(s).toContain('const { canWrite } = useRoles();');
  });
  it('hides Rename, Delete and Duplicate, and disables the use button with one plain line', () => {
    expect(s).toContain('{canWrite ? <button type="button" className="hit text-sm font-normal underline"');
    expect(s).toContain('{canWrite && <div className="flex flex-wrap gap-2">');
    expect(s).toContain("back={canWrite ? { label: 'Duplicate'");
    expect(s).toContain('disabled: !canWrite || !complete || busy');
    expect(s).toContain('reason: !canWrite ? VIEW_ONLY_LINE');
  });
});

describe('403 on an Objective write', () => {
  it('reads as one plain line', async () => {
    const { createApi } = await import('../lib/api');
    const { objectivesApi, objErrorText } = await import('../lib/objectives');
    const f = jest.fn().mockResolvedValue({ ok: false, status: 403, json: async () => ({ code: 'FORBIDDEN', message: 'Forbidden' }) } as Response);
    const api = objectivesApi(createApi('https://a', async () => 't', f));
    const e = await api.step('o1', 'i1', 'submit').catch((x: unknown) => x);
    expect(objErrorText(e)).toBe('Your account does not have access to this.');
  });
});

describe('Library and Reels list for a person who may only look', () => {
  it('hide Select (and long-press selecting), and say why once', () => {
    const g = read('components/LibraryGrid.tsx');
    expect(g).toContain('{!hiddenView && !canWrite && <span');
    expect(g).toContain('{!hiddenView && canWrite && (');
    expect(g).toContain('if (hiddenView || !canWrite || selecting');
    expect(read('components/ReelLibrary.tsx')).toContain('{!!shown.length && canWrite && <button');
  });
});
