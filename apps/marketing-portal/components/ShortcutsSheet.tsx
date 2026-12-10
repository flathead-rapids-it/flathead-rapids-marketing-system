'use client';

import { useEffect, useRef } from 'react';
import { GLOBAL_HELP, pageHelp } from '../lib/commands';
import { useScrollLock } from './useScrollLock';
import { useOverlayKeys } from './useOverlayKeys';

function Table({ title, rows }: { title: string; rows: { keys: string; does: string }[] }) {
  return (
    <section>
      <h3 className="mb-1 font-semibold">{title}</h3>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
        {rows.map((r) => (
          <div key={r.keys + r.does} className="contents">
            <dt><kbd className="rounded border border-neutral-300 px-1.5 py-0.5 font-mono text-xs dark:border-neutral-600">{r.keys}</kbd></dt>
            <dd>{r.does}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

/** Keys for this page and the ones that work everywhere. Desktop only (the shell never opens it on a phone). */
export default function ShortcutsSheet({ path, onClose }: { path: string | null; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useScrollLock(true);
  useOverlayKeys(ref, onClose);
  useEffect(() => ref.current?.focus(), []);
  const page = pageHelp(path);
  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/50" onClick={onClose}>
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label="Keyboard shortcuts"
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        className="max-h-[80dvh] w-full max-w-md overflow-y-auto rounded-xl bg-white p-5 shadow-xl dark:bg-neutral-900"
      >
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-lg font-semibold">Keyboard shortcuts</h2>
          <button type="button" onClick={onClose} className="min-h-11 px-3 font-medium text-brand underline dark:text-sky-400">Close</button>
        </div>
        <div className="flex flex-col gap-4">
          {page && <Table title={`${page.title} page`} rows={page.rows} />}
          <Table title="Everywhere" rows={GLOBAL_HELP} />
        </div>
      </div>
    </div>
  );
}
