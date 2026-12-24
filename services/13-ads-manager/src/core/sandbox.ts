// Does a platform have a REAL sandbox? Review B4: an account marked env='sandbox' is only free of the global cap when the
// platform really separates test money from real money. Meta has no sandbox: every call hits production.
// An adapter may declare it with capabilities.real_sandbox (true/false). Without a declaration this table decides,
// and an unknown platform has none.
const BY_PLATFORM: Record<string, boolean> = { meta_ads: false, google_ads: true, x_ads: true };

export function hasRealSandbox(adapter: { platform: string; capabilities?: unknown } | undefined | null): boolean {
  if (!adapter) return false;
  const declared = (adapter.capabilities as { real_sandbox?: unknown } | undefined)?.real_sandbox;
  if (typeof declared === 'boolean') return declared;
  return BY_PLATFORM[adapter.platform] === true;
}
