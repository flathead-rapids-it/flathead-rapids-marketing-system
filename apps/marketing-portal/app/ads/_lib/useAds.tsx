'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { rolesOf } from '@frys/web-auth';
import { useAuth } from '../../../components/AuthProvider';
import { useApi } from '../../../components/Shell';
import { ADS_LIVE, liveAdsClient, type AdsClient } from '../../../lib/ads-api';
import { createFixtureClient } from './fixtures';
import { meFrom, type Who } from './plans';

// One fixture store per signed-in person for the life of the tab, so a plan made on one Ads page shows on the next.
const stores = new Map<string, AdsClient>();

/** The Ads client (live API or fixtures, see ADS_LIVE), who I am, and whether this is fixture data. */
export function useAds(): { ads: AdsClient; me: Who; fixtures: boolean; name: string } {
  const api = useApi();
  const { account } = useAuth();
  const roles = rolesOf(account);
  const me = useMemo(() => meFrom(account as never, roles), [account, roles.join(',')]); // eslint-disable-line react-hooks/exhaustive-deps
  const name = account?.name || account?.username || 'You';
  const ads = useMemo(() => {
    if (ADS_LIVE) return liveAdsClient(api);
    let c = stores.get(me.id);
    if (!c) { c = createFixtureClient({ me: { id: me.id, name } }); stores.set(me.id, c); }
    return c;
  }, [api, me.id, name]);
  return { ads, me, fixtures: !ADS_LIVE, name };
}

export type Loaded<T> = { data: T | null; error: unknown; busy: boolean; reload: () => void };

/** Runs `fn` on mount and when `deps` change. Only the newest answer counts. */
export function useLoad<T>(fn: () => Promise<T>, deps: unknown[]): Loaded<T> {
  const [state, setState] = useState<{ data: T | null; error: unknown; busy: boolean }>({ data: null, error: null, busy: true });
  const turn = useRef(0);
  const run = useCallback(() => {
    const mine = ++turn.current;
    setState((s) => ({ ...s, busy: true, error: null }));
    fn().then(
      (data) => { if (mine === turn.current) setState({ data, error: null, busy: false }); },
      (error) => { if (mine === turn.current) setState((s) => ({ ...s, error, busy: false })); },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => { run(); }, [run]);
  return { data: state.data, error: state.error, busy: state.busy, reload: run };
}
