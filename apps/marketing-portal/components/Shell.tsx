'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { displayName, hasAnyRole, rolesOf } from '@frys/web-auth';
import { harnessReader } from '../lib/harnessRole';
import { API_URL, useAuth } from './AuthProvider';
import { ApiError, createApi, type Api } from '../lib/api';
import dynamic from 'next/dynamic';
import { OPEN_SHORTCUTS_EVENT } from './shortcutsEvent';
import MobileNav from './MobileNav';
import FeedbackHost from './FeedbackHost';
import { openFeedback } from '../lib/feedback';
import NavBadge from './NavBadge';
import { HOME_HREF, badgeLabel, isActive, navBadges, navFor } from '../lib/nav';
import { objectivesApi } from '../lib/objectives';
import { REDIRECT_FLAG, hasUnsavedInput, redirectMarkerActive, shouldAutoRedirect, startQuietRenewal } from '../lib/session';

// Loaded after first paint: the palette is only used on a keystroke, so it stays out of the first load.
const CommandPalette = dynamic(() => import('./CommandPalette'), { ssr: false });

const ApiContext = createContext<Api | null>(null);

/** The API client for the signed-in person. Only usable inside Shell. */
export function useApi(): Api {
  const api = useContext(ApiContext);
  if (!api) throw new Error('useApi must be used inside Shell');
  return api;
}

// Modest polling for the Moderation badge. The queue page itself refreshes the count as it loads and after each decision.
const WAITING_REFRESH_MS = 5 * 60 * 1000;

const WaitingContext = createContext<{ setWaiting: (n: number | null) => void } | null>(null);

/** Lets the queue page tell the menu badge the true count right after it loads or after approve/reject. */
export function useSetWaiting(): (n: number | null) => void {
  return useContext(WaitingContext)?.setWaiting ?? (() => {});
}

function Centered({ children }: { children: React.ReactNode }) {
  return <main className="mx-auto flex min-h-dvh max-w-md flex-col items-center justify-center gap-4 p-6 text-center">{children}</main>;
}

/**
 * Lets in marketing managers and admins only. Desktop: side menu. Phone: bottom tabs.
 * The API checks the role again on every call; this only keeps others from a broken page.
 */
export default function Shell({ children }: { children: React.ReactNode }) {
  const { enabled, ready, account, signIn, signOut, renew } = useAuth();
  const path = usePathname();
  const [ended, setEnded] = useState(false);
  // True only when Microsoft could not be reached (offline or a real network error).
  const [netFail, setNetFail] = useState(false);
  const [halted, setHalted] = useState(false);
  // renew already retried glitches. Only a real "sign in again" answer shows the banner; a network glitch does not.
  const watchedGetToken = useCallback(
    async (force?: boolean, manual?: boolean) => {
      const r = await renew(force, manual);
      if (r.ok) {
        sessionStorage.removeItem(REDIRECT_FLAG);
        setHalted(false);
        setEnded(false);
        setNetFail(false);
        return r.token;
      }
      if (r.reason === 'halted') {
        // Kill switch: renewal failed too many times. Stop, show the Sign in button, no automatic redirect.
        setHalted(true);
        setNetFail(false);
        setEnded(true);
        return undefined;
      }
      if (r.reason === 'interaction') {
        setNetFail(false);
        setEnded(true);
        return undefined;
      }
      setNetFail(true);
      throw new ApiError('Could not reach Microsoft to renew your sign-in. Check your network and try again.', 0, 'NETWORK');
    },
    [renew],
  );
  const api = useMemo(() => createApi(API_URL, watchedGetToken), [watchedGetToken]);

  // How many files wait for review. Null = unknown (not loaded yet, or the load failed): no badge then.
  const [waiting, setWaiting] = useState<number | null>(null);
  const allowed = ready && !!account && (hasAnyRole(account, ['marketing_manager']) || harnessReader(rolesOf(account)));
  const refreshWaiting = useCallback(async () => {
    try {
      const r = await api.moderationQueue();
      setWaiting(typeof r.total === 'number' ? r.total : r.data.length);
    } catch {
      setWaiting(null);
    }
  }, [api]);
  useEffect(() => {
    if (!allowed) return;
    void refreshWaiting();
    const t = setInterval(() => {
      if (document.visibilityState === 'visible') void refreshWaiting();
    }, WAITING_REFRESH_MS);
    const onVisible = () => {
      if (document.visibilityState === 'visible') void refreshWaiting();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(t);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [allowed, refreshWaiting]);
  const waitingCtl = useMemo(() => ({ setWaiting }), []);

  // Today's counts (needs you, waiting for approval) from the same call the Today page makes. Null = unknown: no badge.
  const [todayView, setTodayView] = useState<{ needs_you: unknown[]; pending_count: number } | null>(null);
  const refreshToday = useCallback(async () => {
    try {
      setTodayView(await objectivesApi(api).today());
    } catch {
      setTodayView(null);
    }
  }, [api]);
  useEffect(() => {
    if (!allowed) return;
    void refreshToday();
    const t = setInterval(() => {
      if (document.visibilityState === 'visible') void refreshToday();
    }, WAITING_REFRESH_MS);
    const onVisible = () => {
      if (document.visibilityState === 'visible') void refreshToday();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(t);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [allowed, refreshToday]);

  useEffect(() => {
    if (!ended || halted) return;
    const fields = Array.from(document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea'));
    if (shouldAutoRedirect({ alreadyRedirected: redirectMarkerActive(sessionStorage.getItem(REDIRECT_FLAG), Date.now()), unsavedInput: hasUnsavedInput(fields) })) {
      sessionStorage.setItem(REDIRECT_FLAG, String(Date.now()));
      signIn(); // comes back to this same page
    }
  }, [ended, halted, signIn]);

  // Renew before the sign-in runs out and whenever the person comes back to the tab.
  useEffect(() => {
    // Signed out or sign-in ended: every timer and listener stops. Only the Sign in button (or Try again) goes on from there.
    if (!account || ended) return;
    return startQuietRenewal({
      renew: () => watchedGetToken().catch(() => undefined),
      doc: document,
      win: window,
      isVisible: () => document.visibilityState === 'visible',
    });
  }, [account, ended, watchedGetToken]);

  if (!enabled) {
    return (
      <Centered>
        <h1 className="text-xl font-semibold">Sign-in is not set up</h1>
        <p className="text-neutral-600 dark:text-neutral-400">This build has no Microsoft sign-in settings. See the portal README.</p>
      </Centered>
    );
  }
  if (!ready) return <Centered><p aria-live="polite">Loading…</p></Centered>;
  if (!account) {
    return (
      <Centered>
        <h1 className="text-2xl font-semibold">Flathead Rapids Marketing</h1>
        <p className="text-neutral-600 dark:text-neutral-400">For the marketing team. Sign in with your club Microsoft account.</p>
        <button type="button" onClick={signIn} className="min-h-12 rounded-lg bg-brand px-6 font-semibold text-white">
          Sign in with Microsoft
        </button>
      </Centered>
    );
  }
  if (!hasAnyRole(account, ['marketing_manager']) && !harnessReader(rolesOf(account))) {
    return (
      <Centered>
        <h1 className="text-xl font-semibold">No access</h1>
        <p className="text-neutral-600 dark:text-neutral-400">
          You are signed in as <strong>{displayName(account)}</strong>, but this portal is for marketing managers and admins.
          Ask an admin to give you the Marketing Manager role.
        </p>
        <button type="button" onClick={signOut} className="min-h-12 px-4 font-medium text-brand underline dark:text-sky-400">
          Sign out
        </button>
      </Centered>
    );
  }

  const roles = rolesOf(account);
  const nav = navFor(roles);
  const badges = navBadges({ moderation: waiting, today: todayView, admin: roles.includes('admin') });
  // Pages draw their own <main>, so the skip link finds it instead of pointing at an id.
  const skip = (e: React.MouseEvent) => {
    const main = document.querySelector<HTMLElement>('main');
    if (!main) return;
    e.preventDefault();
    main.tabIndex = -1;
    main.focus();
  };

  return (
    <ApiContext.Provider value={api}>
      <WaitingContext.Provider value={waitingCtl}>
      <a
        href="#main"
        onClick={skip}
        className="sr-only z-[60] rounded-md bg-white px-4 py-3 font-semibold text-brand dark:text-sky-400 focus:not-sr-only focus:fixed focus:left-2 focus:top-2 dark:bg-neutral-950"
      >
        Skip to content
      </a>
      <div className="flex min-h-dvh">
        <nav aria-label="Main, desktop" className="hidden w-56 shrink-0 flex-col border-r border-neutral-200 p-4 md:sticky md:top-0 md:flex md:h-dvh md:self-start md:overflow-y-auto md:overscroll-contain dark:border-neutral-800">
          <Link href={HOME_HREF} aria-label="Flathead Rapids Marketing, Home" className="mb-6 inline-block min-h-11 font-semibold">Flathead Rapids<br />Marketing</Link>
          <ul className="flex flex-col gap-1">
            {nav.map((n) => (
              <li key={n.href}>
                <Link
                  href={n.href}
                  aria-current={isActive(path, n.href) ? 'page' : undefined}
                  aria-label={badgeLabel(n.label, badges[n.href])}
                  className={`flex min-h-11 items-center gap-2 rounded-md px-3 ${isActive(path, n.href) ? 'bg-brand text-white' : 'hover:bg-neutral-100 dark:hover:bg-neutral-900'}`}
                >
                  <span aria-hidden>{n.icon}</span>
                  {n.label}
                  <NavBadge count={badges[n.href]} className="ml-auto" />
                </Link>
              </li>
            ))}
          </ul>
          <div className="mt-auto text-sm text-neutral-600 dark:text-neutral-400">
            <button type="button" onClick={() => window.dispatchEvent(new Event(OPEN_SHORTCUTS_EVENT))} className="min-h-11 text-left font-medium text-brand underline dark:text-sky-400">
              Keyboard shortcuts
            </button>
            <button type="button" onClick={openFeedback} className="min-h-11 text-left font-medium text-brand underline dark:text-sky-400">
              Send feedback
            </button>
            <p className="truncate">{displayName(account)}</p>
            <button type="button" onClick={signOut} className="min-h-11 font-medium text-brand underline dark:text-sky-400">
              Sign out
            </button>
          </div>
        </nav>

        <div className="flex min-w-0 flex-1 flex-col pb-[var(--tabbar-space)] md:pb-0">
          {ended && (
            <div role="alert" className="flex flex-wrap items-center gap-3 bg-amber-100 p-3 text-amber-950">
              <span>Your sign-in has ended. Sign in again to keep working. Text you typed stays on this page.</span>
              <button type="button" onClick={signIn} className="min-h-11 rounded-lg bg-brand px-4 font-semibold text-white">
                Sign in
              </button>
            </div>
          )}
          {netFail && !ended && (
            <div role="alert" className="flex flex-wrap items-center gap-3 bg-amber-100 p-3 text-amber-950">
              <span>Could not reach Microsoft to renew your sign-in. Check your network and try again.</span>
              <button type="button" onClick={() => void watchedGetToken(true, true).catch(() => undefined)} className="min-h-11 rounded-lg bg-brand px-4 font-semibold text-white">
                Try again
              </button>
            </div>
          )}
          {children}
        </div>

<CommandPalette nav={nav} path={path} />
        <FeedbackHost path={path} />
        <MobileNav items={nav} path={path} name={displayName(account)} onSignOut={signOut} badges={badges} />
      </div>
      </WaitingContext.Provider>
    </ApiContext.Provider>
  );
}
