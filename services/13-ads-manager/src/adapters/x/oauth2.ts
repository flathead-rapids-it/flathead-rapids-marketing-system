/**
 * OAuth 2.0 user-context tokens for the X Ads API (replaces OAuth 1.0a signing, which X retires on 2027-03-31).
 *
 * Docs read 2026-12-26: https://docs.x.com/x-ads-api/fundamentals/making-authenticated-requests,
 * https://docs.x.com/fundamentals/authentication/oauth-2-0/user-access-token and .../oauth-1-0a-token-exchange (refresh section).
 *  - Calls send `Authorization: Bearer <access_token>`. The access token lives 2 hours (`expires_in` seconds).
 *  - Refresh: POST https://api.x.com/2/oauth2/token, form body grant_type=refresh_token + refresh_token.
 *    Confidential client: `Authorization: Basic base64(client_id:client_secret)`. Public client: client_id in the body.
 *  - The refresh token is SINGLE USE: every refresh returns a new one and the old one stops working. X says to save the
 *    new one before using the new access token, and to refresh from one place at a time (two parallel refreshes: one fails).
 *
 * How rotation is kept safe here (no lock service exists, Secrets Manager has no compare-and-set):
 *  1. In this process, one refresh at a time per lane (`inflight`).
 *  2. Before sending a refresh, the stored secret is read again. If a newer, still valid access token is there (another
 *     process rotated), it is used and nothing is sent. The refresh token sent is the stored one, never an older snapshot.
 *  3. The new token set is saved (3 tries) BEFORE the access token is used. If the save fails, the new set is kept in memory
 *     (`pending`), the call fails with a transient error, and the next call saves it first. Nothing is used unsaved.
 *  4. If X rejects the refresh token (invalid_grant) and the stored refresh token differs from the one sent, another process
 *     won the race: wait briefly for its save and use it. If it is the same, the grant is dead: AdsError('auth'), reconnect.
 * shortcut: two processes refreshing in the same second are resolved by step 4 (one retries), not by a lock. A refresh whose
 * answer is lost on the network (timeout after send) may burn the token; the next refresh then needs a reconnect. Upgrade to a
 * lock row in the database if reconnects are ever seen.
 *
 * Nothing here logs a token. Errors carry only a short platform code.
 */
import { AdsError } from '@frys/ads-core';
import type { BaseContext } from '@frys/ads-core';

export const TOKEN_URL = 'https://api.x.com/2/oauth2/token';
const SKEW_MS = 60_000;
const SAVE_TRIES = 3;
const RACE_WAITS_MS = [400, 1200, 3000];
const MAX_ROUNDS = 3;

/** The saved token set. All strings, as in the secret JSON. `expires_at` is epoch milliseconds. */
export interface XTokens { access_token: string; refresh_token: string; expires_at: string }
export type Lane = 'sandbox' | 'production';

/** Reads and writes the token keys of the lane's credential secret. A write keeps every other key. */
export interface XTokenStore {
  read(lane: Lane): Promise<Record<string, string> | undefined>;
  write(lane: Lane, tokens: XTokens): Promise<void>;
}

export interface TokenManagerOptions {
  store?: XTokenStore;
  /** Test hook for the waits in step 4. */
  sleep?: (ms: number) => Promise<void>;
}

const validAt = (c: Readonly<Record<string, string>> | undefined, nowMs: number): boolean =>
  !!c?.access_token && Number(c.expires_at) - SKEW_MS > nowMs;

export class XTokenManager {
  private readonly store?: XTokenStore;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly inflight = new Map<Lane, Promise<string>>();
  /** A refreshed set that could not be saved yet. */
  private readonly pending = new Map<Lane, XTokens>();

  constructor(opts: TokenManagerOptions = {}) {
    this.store = opts.store;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  /** A usable access token for this call. Refreshes (and saves the rotated tokens) only when the one in hand is about to expire. */
  async accessToken(ctx: BaseContext & { account: { env: Lane } }): Promise<string> {
    const c = ctx.credentials;
    const lane = ctx.account.env;
    if (!c?.client_id || (!c.access_token && !c.refresh_token)) {
      const need = ['client_id', 'refresh_token'].filter((k) => !c?.[k]);
      throw new AdsError('auth', `X credentials are missing: ${need.join(', ')}`, { platform: 'x_ads', code: 'missing_credentials' });
    }
    const nowMs = ctx.now().getTime();
    if (validAt(c, nowMs) && !this.pending.has(lane)) return c.access_token;
    let p = this.inflight.get(lane);
    if (!p) {
      p = this.refresh(ctx, lane).finally(() => this.inflight.delete(lane));
      this.inflight.set(lane, p);
    }
    return p;
  }

  private async refresh(ctx: BaseContext, lane: Lane): Promise<string> {
    const snap = ctx.credentials!;
    const nowMs = () => ctx.now().getTime();
    const store = this.store;
    if (!store) throw new AdsError('auth', 'X token is expired and no secret store is wired to save a new one', { platform: 'x_ads', code: 'no_token_store' });

    // A refreshed set from an earlier call that could not be saved: save it first.
    const held = this.pending.get(lane);
    if (held) {
      await this.save(store, lane, held);
      this.pending.delete(lane);
      return held.access_token;
    }

    for (let attempt = 0; ; attempt++) {
      const stored = await store.read(lane).catch(() => { throw new AdsError('transient', 'X token secret could not be read; nothing was sent', { platform: 'x_ads', code: 'token_read_failed' }); });
      const cur = stored ?? snap;
      if (validAt(cur, nowMs())) return cur.access_token; // another process rotated; nothing to send
      const sent = cur.refresh_token;
      if (!sent) throw new AdsError('auth', 'X has no refresh token stored. Connect X again.', { platform: 'x_ads', code: 'no_refresh_token' });
      const out = await this.exchange(ctx, snap.client_id, snap.client_secret, sent);
      if (out.kind === 'ok') {
        const tokens: XTokens = { access_token: out.access, refresh_token: out.refresh, expires_at: String(nowMs() + out.expiresInS * 1000) };
        try { await this.save(store, lane, tokens); } catch (e) {
          this.pending.set(lane, tokens);
          throw e;
        }
        return tokens.access_token;
      }
      // invalid_grant: did another process win the race? Look at what is stored now, waiting briefly for its save.
      let next = await store.read(lane).catch(() => undefined);
      for (const w of RACE_WAITS_MS) {
        if (next?.refresh_token && next.refresh_token !== sent) break;
        await this.sleep(w);
        next = await store.read(lane).catch(() => undefined);
      }
      if (!next?.refresh_token || next.refresh_token === sent || attempt >= MAX_ROUNDS - 1) {
        throw new AdsError('auth', 'X refused the refresh token. Connect X again in Settings > Credentials.', { platform: 'x_ads', code: 'refresh_rejected' });
      }
      // a newer refresh token is stored: the loop reads it again and uses it
    }
  }

  private async save(store: XTokenStore, lane: Lane, tokens: XTokens): Promise<void> {
    let last: unknown;
    for (let i = 0; i < SAVE_TRIES; i++) {
      try { await store.write(lane, tokens); return; } catch (e) { last = e; if (i < SAVE_TRIES - 1) await this.sleep(200 * (i + 1)); }
    }
    void last; // never put the cause in the message: an SDK error may name the secret
    throw new AdsError('transient', 'X tokens were refreshed but could not be saved; no call was made. Will retry.', { platform: 'x_ads', code: 'token_save_failed' });
  }

  private async exchange(ctx: BaseContext, clientId: string, clientSecret: string | undefined, refreshToken: string): Promise<{ kind: 'ok'; access: string; refresh: string; expiresInS: number } | { kind: 'invalid_grant' }> {
    const headers: Record<string, string> = { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' };
    const form: Record<string, string> = { grant_type: 'refresh_token', refresh_token: refreshToken };
    if (clientSecret) headers.Authorization = `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`;
    else form.client_id = clientId;
    let res;
    try {
      res = await ctx.fetch(TOKEN_URL, { method: 'POST', headers, body: new URLSearchParams(form).toString(), signal: ctx.signal });
    } catch {
      throw new AdsError('transient', 'X token request failed before an answer', { platform: 'x_ads', code: 'token_network' });
    }
    let body: any;
    try { body = JSON.parse(await res.text()); } catch { body = undefined; }
    if (res.status === 200 && typeof body?.access_token === 'string' && typeof body?.refresh_token === 'string' && body.access_token && body.refresh_token) {
      const exp = Number(body.expires_in);
      return { kind: 'ok', access: body.access_token, refresh: body.refresh_token, expiresInS: Number.isFinite(exp) && exp > 0 ? exp : 7200 };
    }
    const code = typeof body?.error === 'string' && /^[a-z_]{1,40}$/.test(body.error) ? body.error : undefined;
    if (res.status === 400 && code === 'invalid_grant') return { kind: 'invalid_grant' };
    if (res.status === 429) throw new AdsError('rate', 'X token endpoint rate limit', { platform: 'x_ads', httpStatus: 429, retryAfterS: 60, code: 'token_rate' });
    if (res.status === 400 || res.status === 401 || res.status === 403) throw new AdsError('auth', `X refused the token request (${res.status}${code ? `, ${code}` : ''})`, { platform: 'x_ads', httpStatus: res.status, code: code ?? 'token_refused' });
    throw new AdsError('transient', `X token endpoint error (${res.status})`, { platform: 'x_ads', httpStatus: res.status, code: 'token_http' });
  }
}
