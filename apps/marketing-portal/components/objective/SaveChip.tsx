import { chipText, type SaveState } from '../../lib/autosave';

/** Small status next to the form: Saving…, Saved 10:42, or why it is not saved. The live region stays mounted. */
export default function SaveChip({ state }: { state: SaveState }) {
  const bad = state.kind === 'offline' || state.kind === 'stale' || state.kind === 'error';
  return (
    <span role="status" aria-live="polite" className={`text-sm ${bad ? 'font-medium text-red-800 dark:text-red-300' : 'text-neutral-600 dark:text-neutral-400'}`}>
      {chipText(state)}
    </span>
  );
}
