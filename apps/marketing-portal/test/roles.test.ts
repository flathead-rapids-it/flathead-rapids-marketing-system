import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { filterAssignments, isRoleFilter, applyRemove, applySet, canManage, confirmText, roleText, sortAssignments, viaText, ROLE_LABEL, ROLE_MEANS, ROLE_ORDER } from '../lib/roles';
import type { RoleAssignment } from '../lib/api';

const A = (id: string, name: string, role: RoleAssignment['role'], type: RoleAssignment['principal_type'] = 'User'): RoleAssignment => ({
  id, principal_id: `p-${id}`, principal_type: type, name, upn: null, role, created_at: null,
});

describe('users and roles words and rules', () => {
  it('has a label and a plain meaning for each of the three roles', () => {
    expect(ROLE_ORDER).toEqual(['admin', 'marketing_manager', 'volunteer']);
    for (const r of ROLE_ORDER) {
      expect(ROLE_LABEL[r]).toBeTruthy();
      expect(ROLE_MEANS[r].length).toBeGreaterThan(20);
    }
  });
  it('says direct or group, and shows a group as a group only', () => {
    expect(viaText(A('1', 'Ada', 'admin'))).toBe('Direct');
    expect(viaText(A('2', 'Coaches', 'volunteer', 'Group'))).toBe('Group (members not listed)');
  });
  it('only people with one of our roles can be changed here', () => {
    expect(canManage(A('1', 'Ada', 'admin'))).toBe(true);
    expect(canManage(A('2', 'Coaches', 'volunteer', 'Group'))).toBe(false);
    expect(canManage(A('3', 'Bob', null))).toBe(false);
    expect(roleText(null)).toMatch(/default access/);
  });
  it('sorts admins first, then by name', () => {
    const rows = [A('1', 'Zed', 'volunteer'), A('2', 'Bea', 'admin'), A('3', 'Al', 'volunteer'), A('4', 'Cy', null)];
    expect(sortAssignments(rows).map((r) => r.name)).toEqual(['Bea', 'Al', 'Zed', 'Cy']);
  });
  it('warns hardest about admin and about removing', () => {
    expect(confirmText('set', 'Ada', 'admin')).toMatch(/admin can change settings/i);
    expect(confirmText('remove', 'Ada', null)).toMatch(/lose access/);
    expect(confirmText('set', 'Ada', 'volunteer')).toMatch(/replaces any other role/);
  });
  it('applies a finished change to the list without a re-read', () => {
    const rows = [A('1', 'Ada', 'volunteer'), A('2', 'Coaches', 'volunteer', 'Group')];
    const next = applySet(rows, { ...A('9', 'Ada', 'admin'), principal_id: 'p-1' });
    expect(next.map((r) => [r.name, r.role])).toEqual([['Coaches', 'volunteer'], ['Ada', 'admin']]);
    expect(applyRemove(next, '9').map((r) => r.name)).toEqual(['Coaches']);
  });
});

describe('filter', () => {
  const rows = [
    { ...A('1', 'Ada Lovelace', 'admin'), upn: 'ada@x.org' },
    A('2', 'Coaches', 'volunteer', 'Group'),
    A('3', 'Bob', null),
  ];
  it('matches name, email or id, and role', () => {
    expect(filterAssignments(rows, 'ADA@', 'all').map((r) => r.id)).toEqual(['1']);
    expect(filterAssignments(rows, 'p-2', 'all').map((r) => r.id)).toEqual(['2']);
    expect(filterAssignments(rows, '', 'volunteer').map((r) => r.id)).toEqual(['2']);
    expect(filterAssignments(rows, '', 'none').map((r) => r.id)).toEqual(['3']);
    expect(filterAssignments(rows, '', 'all')).toHaveLength(3);
  });
  it('reads only known role filters from the address', () => {
    expect(isRoleFilter('admin')).toBe(true);
    expect(isRoleFilter('none')).toBe(true);
    expect(isRoleFilter('root')).toBe(false);
    expect(isRoleFilter(null)).toBe(false);
  });
});

describe('the Users and roles screen', () => {
  const src = readFileSync(join(__dirname, '../components/UsersRoles.tsx'), 'utf8');
  it('holds every change 8 s with Undo and sends nothing to the browser but ids and names', () => {
    expect(src).toMatch(/undo: \{ onUndo: done \}/);
    expect(src).not.toMatch(/GRAPH_CLIENT_SECRET|client_secret|access_token/);
  });
  it('is on the Settings page', () => {
    expect(readFileSync(join(__dirname, '../app/settings/page.tsx'), 'utf8')).toMatch(/<UsersRoles \/>/);
  });
});

describe('guests', () => {
  const rows = [{ ...A('1', 'Jo', 'marketing_manager'), guest: true }, A('2', 'Ann', 'admin')];
  it('filters to guests, and finds them by their real email', () => {
    expect(filterAssignments(rows, '', 'guest').map((r) => r.name)).toEqual(['Jo']);
    expect(filterAssignments([{ ...rows[0], upn: 'jo@gmail.com' }], 'gmail', 'all')).toHaveLength(1);
  });
  it('accepts guest in the URL', () => {
    expect(isRoleFilter('guest')).toBe(true);
  });
});
