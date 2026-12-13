// Every table a migration creates must be granted to the frys_mail role in scripts/lib/db-roles.mjs, and nothing else.
// Each migration PR adds its tables there. Audit tables stay insert-only.
import fs from 'node:fs';
import path from 'node:path';

const dir = path.join(__dirname, '../../src/db/migrations');
const roles = fs.readFileSync(path.join(__dirname, '../../../../scripts/lib/db-roles.mjs'), 'utf8');

const created = fs.readdirSync(dir).filter((f) => f.endsWith('.sql'))
  .flatMap((f) => [...fs.readFileSync(path.join(dir, f), 'utf8').matchAll(/CREATE TABLE IF NOT EXISTS (\w+)/g)].map((m) => m[1]))
  .sort();

const block = /\n {2}mail: \{\s*tables: \{([\s\S]*?)\},\s*extraRoles/.exec(roles)?.[1] ?? '';
const granted = [...block.matchAll(/(\w+):/g)].map((m) => m[1]).sort();

describe('frys_mail grants match the migrations', () => {
  it('lists the same tables', () => {
    expect(created.length).toBeGreaterThan(0);
    expect(granted).toEqual(created);
  });
  it('the audit log is insert-only', () => {
    expect(block).toMatch(/people_audit_log: \['SELECT', 'INSERT'\]/);
  });
});
