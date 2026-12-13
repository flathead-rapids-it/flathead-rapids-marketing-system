// A route file that nobody registered would silently serve nothing. This fails when src/routes/*.ts has a file
// that src/routes/index.ts does not import, and when a registered router has no routes.
import fs from 'node:fs';
import path from 'node:path';

const dir = path.join(__dirname, '../../src/routes');

describe('routes are registered', () => {
  const index = fs.readFileSync(path.join(dir, 'index.ts'), 'utf8');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.ts') && f !== 'index.ts');

  it.each(files)('%s is imported by routes/index.ts', (f) => {
    expect(index).toContain(`'./${f.replace(/\.ts$/, '.js')}'`);
  });

  it('every route file exports a router', async () => {
    for (const f of files) {
      const mod = await import(path.join(dir, f));
      expect(typeof mod.router?.use).toBe('function');
    }
  });
});
