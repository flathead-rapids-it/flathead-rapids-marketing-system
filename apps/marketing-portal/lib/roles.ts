// Words and small rules for Settings > Users and roles. Pure, so they are tested without a browser.
import type { RoleAssignment, RoleName } from './api';

export const ROLE_ORDER: RoleName[] = ['admin', 'marketing_manager', 'volunteer'];

export const ROLE_LABEL: Record<RoleName, string> = {
  admin: 'Admin',
  marketing_manager: 'Marketing manager',
  volunteer: 'Volunteer',
};

/** Plain words for each role. Matches what the code lets each role do (apps/marketing-portal/lib/nav.ts, Shell.tsx). */
export const ROLE_MEANS: Record<RoleName, string> = {
  admin: 'Can use everything in the portal, including Settings, and can give or take away roles.',
  marketing_manager: 'Can use the whole portal except Settings: library, moderation, reels, campaigns and measure.',
  volunteer: 'Can sign in, but the portal shows "No access". A volunteer uses the upload site, not this portal.',
};

export const TERMS: Record<string, { label: string; means: string }> = {
  role: { label: 'Role', means: 'What a person may do in the portal. It is an app role set in Microsoft Entra, so Entra is the one source of truth.' },
  direct: { label: 'Direct', means: 'The role was given to this person by name.' },
  group: { label: 'Group', means: 'The role was given to a whole Microsoft 365 group. Everyone in the group gets it. Members are not listed here, and groups inside groups do not get it.' },
  signin: { label: 'Sign out and in', means: 'A role is copied into a person\'s sign-in when they sign in. A change shows for them after they sign out and sign in again.' },
};

export const SIGNIN_NOTE = 'A change reaches a person after they sign out and sign in again. Microsoft can also take a few minutes to show it here.';

/** "Direct", or "Group (members not listed)". */
export function viaText(a: Pick<RoleAssignment, 'principal_type'>): string {
  if (a.principal_type === 'Group') return 'Group (members not listed)';
  return a.principal_type === 'User' ? 'Direct' : 'App';
}

export const roleText = (r: RoleName | null): string => (r ? ROLE_LABEL[r] : 'No portal role (default access)');
/** Short chip text. */
export const chipText = (r: RoleName | null): string => (r ? ROLE_LABEL[r] : 'No role');

/** Can the row be changed here? Only people with one of our three roles. Groups are managed in Entra. */
export const canManage = (a: RoleAssignment): boolean => a.principal_type === 'User' && a.role !== null;

/** Sort: admins first, then managers, volunteers, then the rest; by name inside. */
export function sortAssignments(rows: RoleAssignment[]): RoleAssignment[] {
  const rank = (r: RoleName | null) => (r ? ROLE_ORDER.indexOf(r) : ROLE_ORDER.length);
  return [...rows].sort((a, b) => rank(a.role) - rank(b.role) || a.name.localeCompare(b.name));
}

export type RoleFilter = 'all' | RoleName | 'none' | 'guest';
export const isRoleFilter = (v: string | null): v is RoleFilter => v === 'all' || v === 'none' || v === 'guest' || ROLE_ORDER.includes(v as RoleName);

/** Keep rows that match the search text (name, email or ID) and the role filter. */
export function filterAssignments(rows: RoleAssignment[], text: string, role: RoleFilter): RoleAssignment[] {
  const t = text.trim().toLowerCase();
  return rows.filter((a) => {
    if (role === 'guest' ? !a.guest : role === 'none' ? a.role !== null : role !== 'all' && a.role !== role) return false;
    return !t || [a.name, a.upn ?? '', a.principal_id].some((s) => s.toLowerCase().includes(t));
  });
}

/** Colour of the role chip. */
export const ROLE_CHIP: Record<RoleName | 'none', string> = {
  admin: 'bg-amber-100 text-amber-950 dark:bg-amber-950 dark:text-amber-100',
  marketing_manager: 'bg-sky-100 text-sky-950 dark:bg-sky-950 dark:text-sky-100',
  volunteer: 'bg-neutral-200 text-neutral-900 dark:bg-neutral-800 dark:text-neutral-100',
  none: 'border border-dashed border-neutral-400 text-neutral-700 dark:text-neutral-300',
};

/** The warning shown before a change. */
/** The extra warning when a guest (outside person) would become admin. */
export const guestAdminText = (name: string): string => `${name} is a guest, not staff. Make a guest an admin only if you are sure.`;

export function confirmText(kind: 'set' | 'remove', name: string, role: RoleName | null): string {
  if (kind === 'remove') return `Take away ${name}'s role? They lose access the next time they sign in.`;
  if (role === 'admin') return `Make ${name} an admin? An admin can change settings and give or take away every role.`;
  return `Give ${name} the ${roleText(role)} role? It replaces any other role they have.`;
}

/** Apply a finished change to the list on screen (Microsoft can lag, so the screen does not wait for a re-read). */
export function applySet(rows: RoleAssignment[], made: RoleAssignment): RoleAssignment[] {
  return [...rows.filter((r) => r.principal_id.toLowerCase() !== made.principal_id.toLowerCase() || r.principal_type !== 'User'), made];
}
export const applyRemove = (rows: RoleAssignment[], id: string): RoleAssignment[] => rows.filter((r) => r.id !== id);

export const SETUP_STEPS = [
  'The owner makes a separate Microsoft Entra app for this screen (not the sign-in app).',
  'The owner gives it read permission (and, to change roles, one more permission) and approves it as a tenant admin.',
  'The owner picks how it proves who it is: a token signed by AWS (no secret) or a client secret.',
  'The owner sets the three settings in Terraform and applies them.',
];

export const NOT_CONNECTED_TEXT = 'Not connected to Microsoft Entra yet. Sign-in roles still work.';

/** Said when role changes are off or Microsoft has not granted the permission. One short line. */
export const WRITE_OFF_TEXT = 'Role changes are not enabled.';
export const SETUP_DOC_URL = 'https://github.com/flathead-rapids-it/flathead-rapids-marketing-system/blob/main/docs/users-and-roles.md';
