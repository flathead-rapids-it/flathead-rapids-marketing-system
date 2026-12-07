'use client';

import { useAuth } from './AuthProvider';
import { displayName } from '../lib/auth';

/** Bottom of the page, secondary on purpose: most visitors are parents and should not need to sign in. */
export default function AccountBar() {
  const { enabled, ready, account, signIn, signOut } = useAuth();
  if (!enabled || !ready) return null;

  return (
    <section
      aria-labelledby="staff-signin-heading"
      className="flex flex-col gap-2 border-t border-neutral-200 pt-4 pb-[env(safe-area-inset-bottom)] text-sm text-neutral-600 dark:border-neutral-800 dark:text-neutral-400"
    >
      <h2 id="staff-signin-heading" className="text-base font-semibold text-neutral-900 dark:text-neutral-100">
        Flathead Rapids employees and board members
      </h2>
      <div className="flex items-center justify-between gap-3">
      {account ? (
        <>
          <span className="min-w-0 truncate">
            Signed in as <strong className="font-semibold">{displayName(account)}</strong>
          </span>
          <button type="button" onClick={signOut} className="min-h-12 shrink-0 px-2 font-medium text-brand underline">
            Sign out
          </button>
        </>
      ) : (
        <>
          <span>Team members sign in here.</span>
          <button type="button" onClick={signIn} className="min-h-12 shrink-0 px-2 font-medium text-brand underline">
            Sign in with Microsoft
          </button>
        </>
      )}
      </div>
    </section>
  );
}
