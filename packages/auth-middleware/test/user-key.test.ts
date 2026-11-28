import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

// Decision (issue #19): the user key is the Entra `oid` claim, never `sub`.
// `sub` is different in each app registration, so using it would give one person
// several identities. Service code reads `req.user` as `any`, so the compiler
// cannot catch a slip. This test does.

const REPO = join(__dirname, '..', '..', '..');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    if (name === 'node_modules' || name === 'dist' || name === 'test' || name === '.next') return [];
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return sourceFiles(p);
    return /\.(ts|tsx)$/.test(name) ? [p] : [];
  });
}

describe('user identity key', () => {
  const roots = ['packages', 'services', 'apps'].map((d) => join(REPO, d));
  const files = roots.flatMap((r) => sourceFiles(r));

  it('finds source files to scan', () => {
    expect(files.length).toBeGreaterThan(10);
  });

  it.each([
    ['req.user.sub', /req\.user\.sub\b/],
    ['user.sub', /\buser\.sub\b/],
    ['verifyToken(...).sub', /verifyToken\([^)]*\)\)?\.sub\b/],
  ])('no code reads %s', (_label, pattern) => {
    const offenders = files.filter((f) => pattern.test(readFileSync(f, 'utf8'))).map((f) => f.replace(REPO + '/', ''));
    expect(offenders).toEqual([]);
  });
});
