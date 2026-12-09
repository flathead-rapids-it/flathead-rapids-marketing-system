import type { ReactNode } from 'react';

/**
 * The one page box for portal pages that are a single column (Reels, Measure, Post history, Settings, loading).
 * - mx-auto + max-w-5xl: same width on every page, centered on wide screens.
 * - w-full min-w-0 + grid-cols-[minmax(0,1fr)]: the column can shrink below its content, so no page is wider than the screen.
 * - [overflow-wrap:anywhere]: a long title, id or URL breaks instead of scrolling sideways (320 px and up).
 * - p-4, gap-4: same padding and spacing everywhere.
 * Split-pane pages (Library, Moderation, Objectives) fill the screen on purpose and do not use this.
 */
export const PAGE_SHELL_BASE = 'mx-auto grid w-full min-w-0 max-w-5xl grid-cols-[minmax(0,1fr)] content-start [overflow-wrap:anywhere]';
export const PAGE_SHELL = `${PAGE_SHELL_BASE} gap-4 p-4`;

export default function PageShell({ children, className = '', ...rest }: { children?: ReactNode; className?: string } & React.HTMLAttributes<HTMLElement>) {
  return <main {...rest} className={`${PAGE_SHELL} ${className}`.trim()}>{children}</main>;
}
