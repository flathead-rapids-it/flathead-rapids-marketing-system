'use client';

import { useMemo } from 'react';
import { useApi } from '../Shell';
import { useAuth } from '../AuthProvider';
import { hasAnyRole } from '@frys/web-auth';
import { objectivesApi } from '../../lib/objectives';

/** The Objective calls for the signed-in person. */
export function useObjApi() {
  const api = useApi();
  return useMemo(() => {
    const o = objectivesApi(api);
    // The Next step bar and the Posts tab both read the post list. Calls that overlap share one request.
    const flights = new Map<string, ReturnType<typeof o.items>>();
    const items: typeof o.items = (id) => {
      const live = flights.get(id);
      if (live) return live;
      const p = o.items(id).finally(() => flights.delete(id));
      flights.set(id, p);
      return p;
    };
    return { ...o, items };
  }, [api]);
}

/** What this person may do. The API checks the role again on every call. */
export function useRoles() {
  const { account } = useAuth();
  return { canWrite: hasAnyRole(account, ['marketing_manager']), isAdmin: hasAnyRole(account, ['admin']), me: (account?.idTokenClaims?.oid as string | undefined) ?? account?.localAccountId };
}
