// Logic for scripts/pick-eval.mjs, kept free of AWS and the database so it can be tested.
// Plan: .review/plan-reel-photo-picker.md section 5.

export const MOODS = ['hype', 'joyful', 'calm'];
export const SET_COUNT = 20;
export const SET_SIZE = 10;
export const MIN_WINDOWS = 6;
export const RATING_COLUMNS = ['make_sense_1_5', 'fits_mood_1_5', 'photos_that_should_not_be_there', 'child_over_shown_yes_no', 'post_it_yes_after_1_swap_no'];

/** Small seeded random numbers (mulberry32), so a run can be repeated exactly. */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffle(list, rand) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

const dayKey = (ms) => new Date(ms).toISOString().slice(0, 10);
function weekKey(ms) {
  const d = new Date(ms);
  const t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  const monday = t - ((d.getUTCDay() + 6) % 7) * 86400000;
  return new Date(monday).toISOString().slice(0, 10);
}

/**
 * Event windows: days with at least `need` usable photos; weeks when fewer than MIN_WINDOWS days qualify.
 * Photos with no capture time are left out. Biggest windows first, ties by key, so the result is stable.
 */
export function eventWindows(photos, need = SET_SIZE + 5) {
  const group = (keyOf) => {
    const m = new Map();
    for (const p of photos) if (p.captured_at != null) m.set(keyOf(p.captured_at), [...(m.get(keyOf(p.captured_at)) ?? []), p]);
    return [...m.entries()].filter(([, v]) => v.length >= need).map(([key, items]) => ({ key, items })).sort((a, b) => b.items.length - a.items.length || (a.key < b.key ? -1 : 1));
  };
  let w = group(dayKey);
  let unit = 'day';
  if (w.length < MIN_WINDOWS) {
    const wk = group(weekKey);
    if (wk.length > w.length) {
      w = wk;
      unit = 'week';
    }
  }
  // shortcut: a small Library has no day or week with enough photos. Use all photos as one window, so the sets overlap a lot
  // and the ratings say little about event choice. Upgrade by waiting for more photos per event.
  if (!w.length && photos.length >= need) return { unit: 'all', windows: [{ key: 'whole library', items: photos }] };
  return { unit, windows: w.slice(0, 8) };
}

/** Which (window, mood) pairs the 20 sets use: every mood meets every window as evenly as it can. */
export function setPlan(windows, count = SET_COUNT) {
  if (!windows.length) return [];
  return Array.from({ length: count }, (_, i) => ({ window: windows[i % windows.length], mood: MOODS[(i + Math.floor(i / windows.length)) % MOODS.length] })).map((s, i) => ({ ...s, id: `s${String(i + 1).padStart(2, '0')}` }));
}

/** The two baselines for one window: a random set and the newest set, from the photos that passed the hard rules. */
export function baselines(items, size, rand) {
  const random = shuffle(items, rand).slice(0, size).map((p) => p.id);
  const newest = [...items].sort((a, b) => (b.captured_at ?? 0) - (a.captured_at ?? 0) || (a.id < b.id ? -1 : 1)).slice(0, size).map((p) => p.id);
  return { random, newest };
}

// ---- ratings ----

/** Reads CSV with quoted fields. Returns rows of objects keyed by the header. */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') (cell += '"'), i++;
      else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') (row.push(cell), (cell = ''));
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      cell = '';
      if (row.some((x) => x !== '')) rows.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x !== '')) rows.push(row);
  const [head, ...rest] = rows;
  return (rest ?? []).map((r) => Object.fromEntries(head.map((h, i) => [h.trim(), (r[i] ?? '').trim()])));
}

export const csvCell = (v) => (/[",\n\r]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));

const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

/**
 * Joins ratings to the key (which sheet is which) and checks the plan's pass bar for the picker:
 * mean "make sense" >= 4.0, at least 70% "post as is or after 1 swap", zero "child over-shown".
 * Returns { by: { picker|random|newest: {...} }, pass, unrated }.
 */
export function summarize(ratings, key) {
  const kind = new Map(key.sheets.map((s) => [`${s.set}/${s.sheet}`, s.kind]));
  const by = {};
  let unrated = 0;
  for (const r of ratings) {
    const k = kind.get(`${r.set}/${r.sheet}`);
    if (!k) continue;
    const ms = Number(r.make_sense_1_5);
    if (!(ms >= 1 && ms <= 5)) {
      unrated++;
      continue;
    }
    const b = (by[k] ??= { n: 0, makeSense: [], fitsMood: [], postable: 0, overShown: 0 });
    b.n++;
    b.makeSense.push(ms);
    const fm = Number(r.fits_mood_1_5);
    if (fm >= 1 && fm <= 5) b.fitsMood.push(fm);
    const post = String(r.post_it_yes_after_1_swap_no).toLowerCase().replace(/[\s-]+/g, '_');
    if (post === 'yes' || post === 'after_1_swap') b.postable++;
    if (/^y/i.test(r.child_over_shown_yes_no)) b.overShown++;
  }
  const out = {};
  for (const [k, b] of Object.entries(by)) out[k] = { rated: b.n, mean_make_sense: mean(b.makeSense), mean_fits_mood: mean(b.fitsMood), postable_share: b.n ? b.postable / b.n : null, over_shown: b.overShown };
  const p = out.picker;
  const beats = (x) => (p && out[x] ? p.mean_make_sense > out[x].mean_make_sense : null);
  const pass = p ? { make_sense_4: p.mean_make_sense >= 4, postable_70: p.postable_share >= 0.7, no_over_shown: p.over_shown === 0, beats_random: beats('random'), beats_newest: beats('newest') } : null;
  return { by: out, pass, unrated };
}
