// Words and colours for the credentials page. Pure, so it tests in node.
import type { CredStatus } from '../../lib/credentials-api';

/** The status chip. Not set wins over everything: a channel with a missing field is never shown as working. Never colour alone. */
export function credChip(status: CredStatus, set: boolean): { text: string; cls: string } {
  if (!set) return { text: '○ Not set', cls: 'bg-neutral-200 text-neutral-900 dark:bg-neutral-800 dark:text-neutral-100' };
  if (status === 'ok') return { text: '✓ Working', cls: 'bg-green-100 text-green-900 dark:bg-green-950 dark:text-green-200' };
  if (status === 'needs_auth') return { text: '✕ Needs sign-in', cls: 'bg-red-100 text-red-900 dark:bg-red-950 dark:text-red-200' };
  return { text: '? Not checked', cls: 'bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200' };
}

/** "never", or the date and time in the viewer's zone. */
export function whenText(iso: string | null | undefined): string {
  if (!iso) return 'never';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? 'never' : d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}
