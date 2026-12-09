import { badgeText } from '../lib/nav';

/** A small count bubble on a menu item. Draws nothing for 0 or an unknown count. The link carries the spoken label. */
export default function NavBadge({ count, className = '' }: { count: number | null | undefined; className?: string }) {
  const text = badgeText(count);
  if (!text) return null;
  return (
    <span
      aria-hidden
      data-testid="nav-badge"
      className={`inline-flex min-w-5 items-center justify-center rounded-full bg-red-600 px-1.5 text-xs font-semibold leading-5 text-white ${className}`}
    >
      {text}
    </span>
  );
}
