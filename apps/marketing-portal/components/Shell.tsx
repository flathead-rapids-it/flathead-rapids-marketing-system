'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { displayName, hasAnyRole, rolesOf } from '@frys/web-auth';
import { API_URL, useAuth } from './AuthProvider';
import { createApi, type Api } from '../lib/api';
import { REDIRECT_FLAG, hasUnsavedInput, shouldAutoRedirect } from '../lib/session';

const NAV = [
  { href: '/moderation/', label: 'Moderation', icon: '⚑' },
  { href: '/library/', label: 'Library', icon: '▦' },
  { href: '/reels/', label: 'Reels', icon: '▶' },
  { href: '/campaigns/', label: 'Campaigns', icon: '✉' },
  { href: '/posts/', label: 'Posts', icon: '☰' },
  { href: '/measure/', label: 'Measure', icon: '◔' },
];
const SETTINGS_NAV = { href: '/settings/', label: 'Settings', icon: '⚙' };

const ApiContext = createContext<Api | null>(null);

/** The API client for the signed-in person. Only usable inside Shell. */
export function useApi(): Api {
  const api = useContext(ApiContext);
  if (!api) throw new Error('useApi must be used inside Shell');
  return api;
}

function Centered({ children }: { children: React.ReactNode }) {
  return <main className="mx-auto flex min-h-dvh max-w-md flex-col items-center justify-center gap-4 p-6 text-center">{children}</main>;
}

/**
 * Lets in marketing managers and admins only. Desktop: side menu. Phone: bottom tabs.
 * The API checks the role again on every call; this only keeps others from a broken page.
 */
export default function Shell({ children }: { children: React.ReactNode }) {
  const { enabled, ready, account, signIn, signOut, getToken } = useAuth();
  const path = usePathname();
  const [ended, setEnded] = useState(false);
  // getToken already tried a quiet renewal. If it still has no token, the sign-in has ended.
  const watchedGetToken = useCallback(async () => {
    const t = await getToken();
    if (t) {
      sessionStorage.removeItem(REDIRECT_FLAG);
      setEnded(false);
    } else setEnded(true);
    return t;
  }, [getToken]);
  const api = useMemo(() => createApi(API_URL, watchedGetToken), [watchedGetToken]);

  useEffect(() => {
    if (!ended) return;
    const fields = Array.from(document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea'));
    if (shouldAutoRedirect({ alreadyRedirected: !!sessionStorage.getItem(REDIRECT_FLAG), unsavedInput: hasUnsavedInput(fields) })) {
      sessionStorage.setItem(REDIRECT_FLAG, '1');
      signIn(); // comes back to this same page
    }
  }, [ended, signIn]);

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
  if (!hasAnyRole(account, ['marketing_manager'])) {
    return (
      <Centered>
        <h1 className="text-xl font-semibold">No access</h1>
        <p className="text-neutral-600 dark:text-neutral-400">
          You are signed in as <strong>{displayName(account)}</strong>, but this portal is for marketing managers and admins.
          Ask an admin to give you the Marketing Manager role.
        </p>
        <button type="button" onClick={signOut} className="min-h-12 px-4 font-medium text-brand underline">
          Sign out
        </button>
      </Centered>
    );
  }

  const nav = rolesOf(account).includes('admin') ? [...NAV, SETTINGS_NAV] : NAV;
  const isActive = (href: string) => path === href || path === href.replace(/\/$/, '');

  return (
    <ApiContext.Provider value={api}>
      <div className="flex min-h-dvh">
        <nav aria-label="Main" className="hidden w-56 shrink-0 flex-col border-r border-neutral-200 p-4 md:flex dark:border-neutral-800">
          <p className="mb-6 font-semibold">Flathead Rapids<br />Marketing</p>
          <ul className="flex flex-col gap-1">
            {nav.map((n) => (
              <li key={n.href}>
                <Link
                  href={n.href}
                  aria-current={isActive(n.href) ? 'page' : undefined}
                  className={`flex min-h-11 items-center gap-2 rounded-md px-3 ${isActive(n.href) ? 'bg-brand text-white' : 'hover:bg-neutral-100 dark:hover:bg-neutral-900'}`}
                >
                  <span aria-hidden>{n.icon}</span>
                  {n.label}
                </Link>
              </li>
            ))}
          </ul>
          <div className="mt-auto text-sm text-neutral-600 dark:text-neutral-400">
            <p className="truncate">{displayName(account)}</p>
            <button type="button" onClick={signOut} className="min-h-11 font-medium text-brand underline">
              Sign out
            </button>
          </div>
        </nav>

        <div className="flex min-w-0 flex-1 flex-col pb-16 md:pb-0">
          {ended && (
            <div role="alert" className="flex flex-wrap items-center gap-3 bg-amber-100 p-3 text-amber-950">
              <span>Your sign-in has ended. Sign in again to keep working. Text you typed stays on this page.</span>
              <button type="button" onClick={signIn} className="min-h-11 rounded-lg bg-brand px-4 font-semibold text-white">
                Sign in
              </button>
            </div>
          )}
          {children}
        </div>

        <nav aria-label="Main" className="fixed inset-x-0 bottom-0 flex border-t border-neutral-200 bg-white md:hidden dark:border-neutral-800 dark:bg-neutral-950">
          {nav.map((n) => (
            <Link
              key={n.href}
              href={n.href}
              aria-current={isActive(n.href) ? 'page' : undefined}
              className={`flex min-h-14 flex-1 flex-col items-center justify-center text-sm ${isActive(n.href) ? 'font-semibold text-brand' : ''}`}
            >
              <span aria-hidden>{n.icon}</span>
              {n.label}
            </Link>
          ))}
        </nav>
      </div>
    </ApiContext.Provider>
  );
}
