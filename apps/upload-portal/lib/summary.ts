// Plain-words helpers for the progress card and the summary. Kept free of React so they can be tested.

/** The error texts come from lib/api.ts. A short reason tells a parent what to do next. */
export function failureReason(message: string | undefined): string {
  const m = (message ?? '').toLowerCase();
  if (m.includes('no connection') || m.includes('cancelled')) return 'No signal';
  if (m.includes('timed out') || m.includes('took too long')) return 'Too slow';
  if (m.includes('interrupted')) return 'Connection dropped';
  return 'Server problem';
}

/** The overall bar turns amber when any file failed, so a full bar never looks like full success. */
export const barTone = (failed: number): 'ok' | 'warn' => (failed > 0 ? 'warn' : 'ok');
