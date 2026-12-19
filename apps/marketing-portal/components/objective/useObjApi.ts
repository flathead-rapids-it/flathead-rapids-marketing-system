'use client';

import { useMemo } from 'react';
import { useApi } from '../Shell';
import { useAuth } from '../AuthProvider';
import { hasAnyRole } from '@frys/web-auth';
import { objectivesApi } from '../../lib/objectives';

/** The Objective calls for the signed-in person. */
export function useObjApi() {
  const api = useApi();
  return useMemo(() => objectivesApi(api), [api]);
}

/** What this person may do. The API checks the role again on every call. */
export function useRoles() {
  const { account } = useAuth();
  return { canWrite: hasAnyRole(account, ['marketing_manager']), isAdmin: hasAnyRole(account, ['admin']), me: (account?.idTokenClaims?.oid as string | undefined) ?? account?.localAccountId };
}
