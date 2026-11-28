'use client';

import { useAuth } from './AuthProvider';
import { displayName } from '../lib/auth';

/** Secondary on purpose: most visitors are parents and should not need to sign in. */
export default function AccountBar() {
  const { enabled, ready, account, signIn, signOut } = useAuth();
  if (!enabled || !ready) return null;

  return (
    <div className="flex items-center justify-between gap-3 text-sm text-neutral-600 dark:text-neutral-400">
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
          <span>Part of the team?</span>
          <button type="button" onClick={signIn} className="min-h-12 shrink-0 px-2 font-medium text-brand underline">
            Sign in with Microsoft
          </button>
        </>
      )}
    </div>
  );
}
