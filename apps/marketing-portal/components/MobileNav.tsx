'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import NavBadge from './NavBadge';
import { openFeedback } from '../lib/feedback';
import { badgeLabel, isActive, moreCount, splitNav, type Badges, type NavItem } from '../lib/nav';

const FOCUSABLE = 'a[href],button:not([disabled])';

/** The list under More: the other pages, who is signed in, and Sign out. */
export function MoreSheet(props: {
  items: NavItem[];
  path: string | null;
  name: string;
  onClose: () => void;
  onSignOut: () => void;
  /** Counts by href. Null, 0 or missing: no badge. */
  badges?: Badges;
}) {
  const { items, path, name, onClose, onSignOut, badges } = props;
  const box = useRef<HTMLDivElement>(null);

  // Focus moves in when the sheet opens. Escape closes it. Tab stays inside it.
  useEffect(() => {
    box.current?.querySelector<HTMLElement>(FOCUSABLE)?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
        return;
      }
      if (e.key !== 'Tab' || !box.current) return;
      const els = Array.from(box.current.querySelectorAll<HTMLElement>(FOCUSABLE));
      if (els.length === 0) return;
      const first = els[0];
      const last = els[els.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-40 md:hidden">
      <button type="button" aria-label="Close menu" tabIndex={-1} onClick={onClose} className="absolute inset-0 bg-black/50" />
      <div
        ref={box}
        id="more-sheet"
        role="dialog"
        aria-modal="true"
        aria-label="More"
        className="absolute inset-x-0 bottom-0 max-h-[85dvh] overflow-y-auto overscroll-contain rounded-t-2xl border-t border-neutral-200 bg-white pb-[calc(4rem+env(safe-area-inset-bottom))] dark:border-neutral-800 dark:bg-neutral-950"
      >
        <ul className="p-2">
          {items.map((n) => (
            <li key={n.href}>
              <Link
                href={n.href}
                aria-current={isActive(path, n.href) ? 'page' : undefined}
                aria-label={badgeLabel(n.label, badges?.[n.href])}
                className={`flex min-h-12 items-center gap-3 rounded-md px-3 text-base ${isActive(path, n.href) ? 'bg-brand font-semibold text-white' : 'active:bg-neutral-100 dark:active:bg-neutral-900'}`}
              >
                <span aria-hidden className="w-6 text-center">{n.icon}</span>
                {n.label}
                <NavBadge count={badges?.[n.href]} className="ml-auto" />
              </Link>
            </li>
          ))}
        </ul>
        <div className="flex items-center justify-between gap-3 border-t border-neutral-200 px-5 py-2 text-sm text-neutral-600 dark:border-neutral-800 dark:text-neutral-400">
          <span className="min-w-0 truncate">{name}</span>
          <button type="button" onClick={() => { onClose(); openFeedback(); }} className="min-h-11 shrink-0 px-2 font-medium text-brand underline dark:text-sky-400">
            Send feedback
          </button>
          <button type="button" onClick={onSignOut} className="min-h-11 shrink-0 px-2 font-medium text-brand underline dark:text-sky-400">
            Sign out
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * Phone navigation: up to 4 main pages and a More tab at the bottom, within thumb reach.
 * Everything else lives in the More sheet. The same items and roles as the desktop menu.
 */
export default function MobileNav(props: { items: NavItem[]; path: string | null; name: string; onSignOut: () => void; badges?: Badges }) {
  const { items, path, name, onSignOut, badges } = props;
  const { tabs, more } = splitNav(items);
  const [open, setOpen] = useState(false);
  const moreBtn = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);

  // Going to another page closes the sheet.
  useEffect(() => setOpen(false), [path]);
  // Closing hands focus back to the More tab.
  useEffect(() => {
    if (wasOpen.current && !open) moreBtn.current?.focus();
    wasOpen.current = open;
  }, [open]);

  const moreActive = more.some((n) => isActive(path, n.href));
  const tab = 'flex min-h-14 min-w-0 flex-col items-center justify-center gap-0.5 px-0.5 text-xs tracking-tight';
  const cols = tabs.length + (more.length ? 1 : 0);

  return (
    <>
      <nav
        aria-label="Main, phone"
        style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}
        className="phone-tabs fixed inset-x-0 bottom-0 z-50 grid border-t border-neutral-200 bg-white pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] md:hidden dark:border-neutral-800 dark:bg-neutral-950"
      >
        {tabs.map((n) => (
          <Link
            key={n.href}
            href={n.href}
            aria-current={isActive(path, n.href) ? 'page' : undefined}
            aria-label={badgeLabel(n.label, badges?.[n.href])}
            className={`${tab} relative ${isActive(path, n.href) ? 'font-semibold text-brand dark:text-sky-400' : ''}`}
          >
            <span aria-hidden className="text-lg leading-none">{n.icon}</span>
            {n.label}
            <NavBadge count={badges?.[n.href]} className="absolute right-1/4 top-1" />
          </Link>
        ))}
        {more.length > 0 && (
          <button
            ref={moreBtn}
            type="button"
            aria-haspopup="dialog"
            aria-expanded={open}
            aria-controls="more-sheet"
            aria-label={badgeLabel('More', moreCount(more, badges))}
            onClick={() => setOpen((o) => !o)}
            className={`${tab} relative ${moreActive || open ? 'font-semibold text-brand dark:text-sky-400' : ''}`}
          >
            <span aria-hidden className="text-lg leading-none">⋯</span>
            More
            <NavBadge count={moreCount(more, badges)} className="absolute right-1/4 top-1" />
            {moreActive && <span className="sr-only"> (current page is in this list)</span>}
          </button>
        )}
      </nav>
      {open && <MoreSheet items={more} path={path} name={name} onClose={() => setOpen(false)} onSignOut={onSignOut} badges={badges} />}
    </>
  );
}
