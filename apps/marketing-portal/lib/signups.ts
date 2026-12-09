// Checks for the "Add signups" form. Counts only: the API stores a number, a day, and an optional post.

export const MAX_SIGNUPS = 100_000;

/** The typed count and day, or the plain-words problem. */
export function signupProblem(qtyText: string, day: string, today = new Date().toISOString().slice(0, 10)): { error: string; quantity: 0 } | { error: ''; quantity: number } {
  const t = qtyText.trim().replace(/,/g, '');
  if (!/^\d+$/.test(t)) return { error: 'Type a whole number of signups.', quantity: 0 };
  const n = Number(t);
  if (n < 1) return { error: 'Type at least 1.', quantity: 0 };
  if (n > MAX_SIGNUPS) return { error: `That is more than ${MAX_SIGNUPS.toLocaleString('en-US')}. Check the number.`, quantity: 0 };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return { error: 'Pick the day.', quantity: 0 };
  // A day in the future is refused by the API too (one day of slack for the time zone).
  if (Date.parse(`${day}T00:00:00Z`) > Date.parse(`${today}T00:00:00Z`) + 2 * 86_400_000) return { error: 'That day is in the future.', quantity: 0 };
  return { error: '', quantity: n };
}
