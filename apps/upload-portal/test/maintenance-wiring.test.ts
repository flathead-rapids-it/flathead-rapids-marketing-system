import { readFileSync } from 'fs';
import { join } from 'path';

const read = (f: string) => readFileSync(join(__dirname, '../../..', f), 'utf8');

describe('maintenance mode wiring', () => {
  it('a portal deploy never deletes the switch file', () => {
    expect(read('.github/workflows/deploy-portal.yml')).toMatch(/s3 sync .*--delete --exclude maintenance\.json/);
  });

  it('both portals wrap their pages in the gate, inside the sign-in provider', () => {
    const m = read('apps/marketing-portal/app/layout.tsx');
    expect(m.indexOf('<AuthProvider>')).toBeLessThan(m.indexOf('<MaintenanceGate>'));
    const u = read('apps/upload-portal/app/page.tsx');
    expect(u.indexOf('<AuthProvider>')).toBeLessThan(u.indexOf('<MaintenanceGate>'));
  });

  it('the gate fails open and only lets admins through', () => {
    const g = read('packages/web-auth/src/MaintenanceGate.tsx');
    expect(g).toContain('setM(MAINTENANCE_OFF)');
    expect(g).toContain("includes('admin')");
  });
});
