// U25: fixture lint. Test files may name only invented people (the Joey Doe family) and fake domains.
// Fails the build when a test file contains an email on a real-looking domain, or a first_name / last_name that is not
// in the allowed lists of test/helpers/fixtures.ts. Real families' data must never reach the repo.
import fs from 'node:fs';
import path from 'node:path';
import { ALLOWED_FIRST_NAMES, ALLOWED_LAST_NAMES, FAKE_DOMAINS, isFakeAddress } from '../helpers/fixtures';

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const NAME = /\b(first_name|last_name)\s*:\s*['"`]([^'"`]*)['"`]/g;
// Words that look like an email but are not (npm scopes, decorators, git author ids).
const NOT_EMAIL = (s: string) => /^@/.test(s) || /\.(ts|js|json|mjs)$/.test(s);

export function lintSource(src: string): string[] {
  const problems: string[] = [];
  for (const m of src.matchAll(EMAIL)) {
    if (NOT_EMAIL(m[0])) continue;
    if (!isFakeAddress(m[0])) problems.push(`address on a real-looking domain: ${m[0]}`);
  }
  for (const m of src.matchAll(NAME)) {
    const list = m[1] === 'first_name' ? ALLOWED_FIRST_NAMES : ALLOWED_LAST_NAMES;
    // Values built at run time (${...}) and empty strings are not names.
    if (m[2] && !m[2].includes('${') && !list.includes(m[2])) problems.push(`${m[1]} not in the allowed list: ${m[2]}`);
  }
  return problems;
}

function* testFiles(dir: string): Generator<string> {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* testFiles(p);
    else if (/\.(ts|json|csv|sql)$/.test(e.name)) yield p;
  }
}

const root = path.join(__dirname, '..');
const SELF = path.basename(__filename);

describe('fixture lint', () => {
  const files = [...testFiles(root)].filter((f) => path.basename(f) !== SELF);

  it('scans test files', () => {
    expect(files.length).toBeGreaterThan(5);
  });

  it.each(files.map((f) => [path.relative(root, f), f]))('%s has only fake names and fake domains', (_rel, file) => {
    expect(lintSource(fs.readFileSync(file, 'utf8'))).toEqual([]);
  });

  // The rule itself, tried on text built at run time so this file stays clean.
  describe('the rule catches what it should', () => {
    const at = '@';
    it('real-looking address', () => {
      expect(lintSource(`const e = 'pat.smith${at}gmail.com'`)).toHaveLength(1);
      expect(lintSource(`const e = 'pat${at}club.org'`)).toHaveLength(1);
    });
    it('fake domains and sub-domains pass', () => {
      for (const d of FAKE_DOMAINS) expect(lintSource(`'a${at}${d}' 'b${at}mail.${d}'`)).toEqual([]);
    });
    it('a lookalike domain does not pass', () => {
      expect(lintSource(`'a${at}notexample.com'`)).toHaveLength(1);
      expect(lintSource(`'a${at}example.com.evil.io'`)).toHaveLength(1);
    });
    it('names outside the Doe and Roe families', () => {
      expect(lintSource(`{ first_name: 'Quentin', last_name: 'Doe' }`)).toHaveLength(1);
      expect(lintSource(`{ first_name: 'Joey', last_name: 'Zzyzx' }`)).toHaveLength(1);
      expect(lintSource(`{ first_name: 'Joey', last_name: 'Doe' }`)).toEqual([]);
    });
  });
});
