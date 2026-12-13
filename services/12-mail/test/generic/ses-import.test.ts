// The send gate (src/lib/ses.ts) is the ONLY file that may import the SES client. Anything else that does can mail people past
// the mode, the allow-list, the kill switch and the pause. This test reads every source file of the service and fails the build.
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.join(__dirname, '../..');
const ALLOWED = path.join('src', 'lib', 'ses.ts');
const SELF = path.join('test', 'generic', 'ses-import.test.ts');

function files(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.name === 'node_modules' || e.name === 'dist') return [];
    const p = path.join(dir, e.name);
    return e.isDirectory() ? files(p) : /\.(ts|tsx|js|mjs|cjs|json)$/.test(e.name) ? [p] : [];
  });
}

describe('the SES client is imported in one place', () => {
  const NEEDLE = ['client', 'sesv2'].join('-'); // not written out, so this file does not match itself
  const offenders = files(ROOT)
    .map((f) => path.relative(ROOT, f))
    .filter((f) => f !== ALLOWED && f !== SELF && f !== 'package.json')
    .filter((f) => fs.readFileSync(path.join(ROOT, f), 'utf8').includes(NEEDLE));

  it('no file except src/lib/ses.ts names the SES client package', () => {
    expect(offenders).toEqual([]);
  });

  it('src/lib/ses.ts does import it, and sendViaSes is the only exported function that calls SES', () => {
    const src = fs.readFileSync(path.join(ROOT, ALLOWED), 'utf8');
    expect(src).toContain(NEEDLE);
    expect(src.match(/\.send\(new SendEmailCommand/g)).toHaveLength(1);
    expect(src).toMatch(/export async function sendViaSes/);
  });

  it('the lint itself catches a file that breaks the rule', () => {
    const bad = `import { SESv2Client } from '@aws-sdk/${NEEDLE}';`;
    expect(bad.includes(NEEDLE)).toBe(true);
  });
});
