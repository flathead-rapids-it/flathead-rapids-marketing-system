'use client';

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useApi } from './Shell';
import { pickedUploaderLabel, uploaderRows, type UploaderOption, type UploaderRow } from '../lib/library';

const input = 'min-h-11 min-w-0 rounded-md border border-neutral-300 px-2 dark:border-neutral-700 dark:bg-neutral-900';

type Picked = { name: string | null; contact: string | null };

/**
 * "Uploaded by": a combobox. Focus shows everyone who sent photos, typing narrows by name or email.
 * Each (name, contact) pair is its own row. If the list cannot load, it falls back to a plain text box (name or email contains).
 */
export default function UploaderPicker({
  value,
  text,
  onPick,
  onText,
}: {
  value: Picked;
  text: string;
  onPick: (p: Picked) => void;
  onText: (t: string) => void;
}) {
  const api = useApi();
  const id = useId();
  const [all, setAll] = useState<UploaderOption[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const [active, setActive] = useState(0);
  const [focused, setFocused] = useState(false);
  const loading = useRef(false);
  const box = useRef<HTMLInputElement>(null);

  const load = () => {
    if (all || loading.current) return;
    loading.current = true;
    api
      .libraryUploaders()
      .then((r) => setAll(r.data))
      .catch(() => setFailed(true))
      .finally(() => {
        loading.current = false;
      });
  };

  const rows = useMemo(() => (all ? uploaderRows(all, typed) : []), [all, typed]);
  useEffect(() => setActive(0), [typed]);

  const picked = value.name !== null || value.contact !== null;
  const pickedLabel = picked ? pickedUploaderLabel(value.name, value.contact) : '';

  if (failed) {
    return (
      <label className="grid gap-1 text-sm">
        Uploaded by
        <input value={text} onChange={(e) => onText(e.target.value)} placeholder="Name or email" className={input} />
      </label>
    );
  }

  const choose = (r: UploaderRow) => {
    onPick({ name: r.name, contact: r.contact });
    setTyped('');
    setOpen(false);
    box.current?.blur(); // the box then shows the picked label
  };
  const optId = (i: number) => `${id}-o${i}`;

  return (
    <div className="grid gap-1 text-sm">
      <label htmlFor={`${id}-in`}>Uploaded by</label>
      <div className="flex gap-2">
        <input
          id={`${id}-in`}
          ref={box}
          role="combobox"
          aria-expanded={open}
          aria-controls={`${id}-list`}
          aria-autocomplete="list"
          aria-activedescendant={open && rows[active] ? optId(active) : undefined}
          autoComplete="off"
          value={focused ? typed : pickedLabel || text}
          placeholder={focused ? 'Type a name or email' : 'Anyone'}
          onFocus={() => {
            setFocused(true);
            setOpen(true);
            load();
          }}
          onBlur={() => {
            setFocused(false);
            setOpen(false);
            setTyped('');
          }}
          onChange={(e) => {
            setTyped(e.target.value);
            setOpen(true);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setOpen(true);
              setActive((a) => Math.min(a + 1, Math.max(rows.length - 1, 0)));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setActive((a) => Math.max(a - 1, 0));
            } else if (e.key === 'Enter' && open) {
              // Enter picks the highlighted row; it never submits the filter form while the list is open.
              e.preventDefault();
              if (rows[active]) choose(rows[active]);
            } else if (e.key === 'Escape' && open) {
              e.preventDefault();
              e.stopPropagation();
              setOpen(false);
              setTyped('');
            }
          }}
          className={`${input} flex-1`}
        />
        {(picked || text) && (
          <button
            type="button"
            aria-label="Clear uploaded by"
            onClick={() => {
              onPick({ name: null, contact: null });
              onText('');
              setTyped('');
            }}
            className="min-h-11 min-w-11 rounded-md border border-neutral-300 dark:border-neutral-700"
          >
            ×
          </button>
        )}
      </div>
      {open && (
        <ul id={`${id}-list`} role="listbox" aria-label="Uploaders" className="max-h-64 overflow-y-auto overscroll-contain rounded-md border border-neutral-300 bg-white dark:border-neutral-700 dark:bg-neutral-950">
          {!all && <li className="min-h-11 px-3 py-3 text-neutral-600 dark:text-neutral-400">Loading…</li>}
          {all && rows.length === 0 && <li className="min-h-11 px-3 py-3 text-neutral-600 dark:text-neutral-400">No one matches “{typed.trim()}”</li>}
          {rows.map((r, i) => (
            <li
              key={r.key}
              id={optId(i)}
              role="option"
              aria-selected={i === active}
              onPointerDown={(e) => e.preventDefault()}
              onClick={() => choose(r)}
              className={`flex min-h-14 cursor-pointer items-center justify-between gap-3 px-3 py-2 ${i === active ? 'bg-neutral-100 dark:bg-neutral-800' : ''}`}
            >
              <span className="min-w-0">
                <span className="block truncate font-medium">{r.primary}</span>
                {r.secondary && <span className="block truncate text-xs text-neutral-600 dark:text-neutral-400">{r.secondary}</span>}
              </span>
              <span className="shrink-0 text-xs text-neutral-600 dark:text-neutral-400">{r.count.toLocaleString('en-US')}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
