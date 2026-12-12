import type { ReactNode } from 'react';

/**
 * The one page box for portal pages that are a single column (Reels, Measure, Post history, Settings, loading).
 * - no max width: the page fills the browser width, like Library.
 * - w-full min-w-0 + grid-cols-[minmax(0,1fr)]: the column can shrink below its content, so no page is wider than the screen.
 * - [overflow-wrap:anywhere]: a long title, id or URL breaks instead of scrolling sideways (320 px and up).
 * - p-4, gap-4: same padding and spacing everywhere.
 * Split-pane pages (Library, Moderation, Objectives) fill the screen on purpose and do not use this.
 */
export const PAGE_SHELL_BASE = 'grid w-full min-w-0 grid-cols-[minmax(0,1fr)] content-start [overflow-wrap:anywhere]';
export const PAGE_SHELL = `${PAGE_SHELL_BASE} gap-4 p-4`;

/** A page whose action bar must stay at the bottom of the screen even when the content is short (the Reel maker, the Reel page). The bar has mt-auto. */
export const PAGE_SHELL_FILL = 'flex w-full min-w-0 flex-col gap-4 p-4 min-h-[calc(100dvh-var(--tabbar-space))] md:min-h-dvh [overflow-wrap:anywhere] [&>*]:min-w-0';

export default function PageShell({ children, className = '', ...rest }: { children?: ReactNode; className?: string } & React.HTMLAttributes<HTMLElement>) {
  return <main {...rest} className={`${PAGE_SHELL} ${className}`.trim()}>{children}</main>;
}
