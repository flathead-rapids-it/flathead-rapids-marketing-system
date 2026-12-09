'use client';

import { useEffect, useState } from 'react';
import { useAuth } from './AuthProvider';
import { rolesOf } from './config';
import { MAINTENANCE_OFF, gateView, parseMaintenance, type Maintenance } from './maintenance';

// Own styles, so it looks the same in both portals. Colours follow the phone's light/dark setting.
const CSS = `
.mg-page{min-height:100dvh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;padding:24px;text-align:center;background:#fff;color:#171717}
.mg-page h1{font-size:1.5rem;font-weight:700;margin:0}
.mg-page p{margin:0;max-width:28rem;font-size:1.05rem;line-height:1.5}
.mg-eta{font-weight:600}
.mg-icon{font-size:3rem;line-height:1}
.mg-btn{min-height:48px;padding:0 20px;border-radius:10px;border:0;background:#0a6cbc;color:#fff;font-weight:600;font-size:1rem}
.mg-staff{margin-top:12px;font-size:.9rem;opacity:.8}
.mg-banner{position:sticky;top:0;z-index:60;padding:8px 12px;background:#fde68a;color:#451a03;text-align:center;font-size:.9rem;border-bottom:1px solid #d97706}
@media (prefers-color-scheme:dark){.mg-page{background:#0a0a0a;color:#ededed}.mg-banner{background:#78350f;color:#fef3c7;border-color:#b45309}}
`;

/**
 * Wraps a portal. Reads /maintenance.json. OFF (or unreadable): shows the portal.
 * ON: visitors see a friendly page; a signed-in admin sees the portal with a banner.
 * Put it inside AuthProvider.
 */
export default function MaintenanceGate({ children }: { children: React.ReactNode }) {
  const { enabled, ready, account, signIn } = useAuth();
  const [m, setM] = useState<Maintenance | null>(null);

  useEffect(() => {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 4000);
    // The time in the address stops phones and CloudFront from showing an old answer.
    fetch(`/maintenance.json?t=${Date.now()}`, { cache: 'no-store', signal: ctl.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => setM(parseMaintenance(j)))
      .catch(() => setM(MAINTENANCE_OFF)) // fail open
      .finally(() => clearTimeout(timer));
    return () => {
      ctl.abort();
      clearTimeout(timer);
    };
  }, []);

  if (!m) return null;
  const isAdmin = rolesOf(account).includes('admin');
  // Wait for sign-in to finish before deciding, so an admin does not see the block flash.
  const view = m.on && enabled && !ready ? null : gateView(m, isAdmin);
  if (view === null) return null;
  if (view === 'open') return <>{children}</>;

  if (view === 'banner') {
    return (
      <>
        <style>{CSS}</style>
        <div className="mg-banner" role="status">
          Maintenance mode is ON. Visitors see the maintenance page. You see the site because you are an admin.
        </div>
        {children}
      </>
    );
  }

  return (
    <>
      <style>{CSS}</style>
      <main className="mg-page" role="status" aria-live="polite">
        <div className="mg-icon" aria-hidden="true">🛠️</div>
        <h1>Under construction</h1>
        <p>{m.message}</p>
        {m.eta ? <p className="mg-eta">{m.eta}</p> : null}
        {enabled && ready && !account ? (
          <p className="mg-staff">
            Team member?{' '}
            <button type="button" className="mg-btn" onClick={signIn}>
              Sign in with Microsoft
            </button>
          </p>
        ) : null}
      </main>
    </>
  );
}
