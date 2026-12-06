import { safePermalink } from '../../lib/permalink';

const NAME: Record<string, string> = { facebook: 'Facebook', instagram: 'Instagram' };

/** "Open on Instagram" / "Open on Facebook" in a new tab. Renders nothing when there is no safe link. Keep it out of other links. */
export default function OpenOnPlatform({ platform, permalink, className = '' }: { platform: string; permalink: string | null | undefined; className?: string }) {
  const href = safePermalink(platform, permalink);
  if (!href) return null;
  const name = NAME[platform];
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={`inline-flex min-h-11 items-center gap-1 break-words text-sm underline ${className}`}>
      <svg aria-hidden viewBox="0 0 16 16" className="size-4 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
        <path d="M9 2h5v5M14 2 7 9M12 10v3a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h3" />
      </svg>
      <span>Open on {name}</span>
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
}
