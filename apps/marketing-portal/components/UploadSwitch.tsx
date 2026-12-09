'use client';

import { useCallback, useEffect, useState } from 'react';
import { rolesOf } from '@frys/web-auth';
import { useAuth } from './AuthProvider';
import { useApi } from './Shell';
import Wait from './Wait';
import { PAGE_SHELL } from './PageShell';
import { Alert, msg, primary, secondary } from './ui';
import type { VerificationSetting } from '../lib/api';
import { OFF_WARNING, SES_NOTE, SWITCH_LABEL, changedText, stateText } from '../lib/uploadSwitch';

/** Admin settings: one switch for the upload site. The API refuses anyone who is not an admin. */
export default function UploadSwitch() {
  const api = useApi();
  const { account } = useAuth();
  const admin = rolesOf(account).includes('admin');
  const [setting, setSetting] = useState<VerificationSetting | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmOff, setConfirmOff] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    setBusy(true);
    try {
      setSetting(await api.verificationSetting());
    } catch (e) {
      setError(msg(e, 'Could not load the setting.'));
    } finally {
      setBusy(false);
    }
  }, [api]);

  useEffect(() => {
    if (admin) void load();
  }, [admin, load]);

  const save = async (required: boolean) => {
    setConfirmOff(false);
    setError(null);
    setBusy(true);
    try {
      setSetting(await api.setVerificationSetting(required));
    } catch (e) {
      setError(msg(e, 'Could not save the setting. Nothing was changed.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className={PAGE_SHELL}>
      <h1 className="text-xl font-semibold">Settings</h1>
      {!admin ? (
        <p role="alert" className="rounded-md bg-amber-100 p-3 text-amber-950">Only an admin can change settings.</p>
      ) : (
        <section aria-labelledby="uv-title" className="grid gap-3 rounded-lg border border-neutral-300 p-4 dark:border-neutral-700">
          <h2 id="uv-title" className="text-lg font-semibold">{SWITCH_LABEL}</h2>
          <div className="min-h-24">
            {setting && (
              <>
                <p className="font-medium" aria-live="polite">{stateText(setting)}</p>
                <p className="text-sm text-neutral-600 dark:text-neutral-400">{changedText(setting)}</p>
              </>
            )}
          </div>
          {error && <Alert>{error}</Alert>}
          <Wait active={busy} message="Working" usually="Usually 1-3 s." scroll={false} />
          {confirmOff ? (
            <div role="alertdialog" aria-label="Turn off verification" className="grid gap-3 rounded-md bg-red-50 p-3 text-red-900 dark:bg-red-950 dark:text-red-100">
              <p className="font-semibold">Turn this off? {OFF_WARNING}.</p>
              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={() => void save(false)} disabled={busy} className="min-h-11 rounded-lg bg-red-700 px-4 font-semibold text-white disabled:opacity-50">
                  Yes, turn off
                </button>
                <button type="button" onClick={() => setConfirmOff(false)} className={secondary}>Keep it on</button>
              </div>
            </div>
          ) : (
            setting && (
              <button
                type="button"
                role="switch"
                aria-checked={setting.required}
                aria-label={SWITCH_LABEL}
                disabled={busy}
                onClick={() => (setting.required ? setConfirmOff(true) : void save(true))}
                className={`${setting.required ? secondary : primary} w-full sm:w-auto`}
              >
                {setting.required ? 'Turn off' : 'Turn on'}
              </button>
            )
          )}
          {!setting && error && <button type="button" onClick={() => void load()} className={secondary}>Try again</button>}
          <p className="rounded-md bg-neutral-100 p-3 text-sm dark:bg-neutral-900">{SES_NOTE}</p>
          <p className="text-sm text-neutral-600 dark:text-neutral-400">A change reaches the upload site within 30 seconds. Each change is recorded with who made it.</p>
        </section>
      )}
    </main>
  );
}
