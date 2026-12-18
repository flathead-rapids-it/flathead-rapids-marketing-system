// Which season a GotSport team belongs to. The teams file has no season column, so it is read from the team itself.
// A season is ONE calendar year plus a term: "2027 Spring", "2026 Fall". The club plays two seasons a year.
//
// RULE (change it here, nowhere else). Two questions, answered separately:
//
//  1. YEAR. A team name carries the birth year(s) of its players (B2014AC, G2012/13 SE, B2010/2011/2012 SE) and the Age
//     column says the age group (U13). Age group = (year the playing year ends) - birth year, so birth year + age = the year
//     the playing year ENDS (B2014 + U13 = 2027). The age groups of one playing year are shared by both seasons in it:
//     Fall 2026 and Spring 2027 both use "2027" age groups. The file confirms the scale: its "Calendar Year ... Date of
//     Birth" column says U13 (01/01/01) = 2001 + 2 x 13 = 2027, the age table of the export. A name with several birth
//     years gives one candidate per year; the LATEST candidate not after the export's table year wins. No birth year, no
//     usable age, or only later candidates: the year is not known.
//  2. TERM (Spring or Fall). Nothing in the GotSport exports says it: no season, registration, program, event or date
//     column exists (only the export date and the age table above, which both seasons share). So the term is read ONLY
//     from the team name when it says so ("Spring", "Fall", "Autumn", optionally with a year: "Fall 2026"). A name that
//     says "Fall 2026" is taken as it is. Otherwise the term is not known, unless the person importing chose a fallback
//     term for the run ("assume Spring" or "assume Fall"; see the `term` import option). With no fallback: Unknown.
//
//  Year of the season from the playing year Y that ends in year Y: Spring is in Y, Fall is in Y - 1.
//  Year known but term not known: "Unknown" (nothing is guessed). The count of those teams per year is reported
//  (`season_year_only:<Y>`), so the person can see what a fallback term would do.
// shortcut: a team with a year range like B2008/09 U18 is filed in the latest year that fits, not asked about.
// Upgrade to a review list if the owner finds teams filed in the wrong season.
import type { TeamRow } from './parse.js';

export type Term = 'Spring' | 'Fall';
export const UNKNOWN_SEASON = 'Unknown';
/** The Unknown season has dates in the past and one day long, so no "current season" lookup ever picks it. */
export const UNKNOWN_DATES = { starts_on: '1900-01-01', ends_on: '1900-01-01' };

export interface SeasonSpec {
  name: string; starts_on: string; ends_on: string; unknown: boolean;
  year: number | null; term: Term | null;
  /** Unknown only: the calendar year the team would be in for Spring (playing year end), when the year is known but not the term. */
  year_only?: number;
}

/** Spring = 1 Jan to 30 Jun, Fall = 1 Jul to 31 Dec: two halves of the calendar year, no gap, no overlap. */
export const seasonOf = (year: number, term: Term): SeasonSpec => ({
  name: `${year} ${term}`, year, term, unknown: false,
  starts_on: term === 'Spring' ? `${year}-01-01` : `${year}-07-01`,
  ends_on: term === 'Spring' ? `${year}-06-30` : `${year}-12-31`,
});
export const unknownSeason = (year_only?: number): SeasonSpec =>
  ({ name: UNKNOWN_SEASON, ...UNKNOWN_DATES, unknown: true, year: null, term: null, ...(year_only ? { year_only } : {}) });

/** The playing year (the year it ends in) that contains a day: Aug to Dec belong to the next year. Used for age groups. */
export const endYearOfDay = (day: string): number => Number(day.slice(0, 4)) + (Number(day.slice(5, 7)) >= 8 ? 1 : 0);

/** Birth years in a team name: 2014, 2008/09, 2010/2011/2012. Empty when there are none. A "Fall 2026" stamp is not a birth year. */
export function birthYearsOf(name: string): number[] {
  const m = /(?<!\d)(20\d\d)((?:\/(?:20)?\d\d(?!\d))*)/.exec(stripStamp(name));
  if (!m) return [];
  const first = Number(m[1]);
  const rest = m[2].split('/').filter(Boolean).map((s) => (s.length === 2 ? Number(`${m[1].slice(0, 2)}${s}`) : Number(s)));
  return [first, ...rest];
}

const STAMP = /\b(?:(20\d\d)\s*(spring|fall|autumn)|(spring|fall|autumn)\s*(20\d\d))\b/i;
const stripStamp = (name: string): string => name.replace(STAMP, ' ');
const termWord = (w: string): Term => (w.toLowerCase() === 'spring' ? 'Spring' : 'Fall');

/** "Fall 2026" in a team name: the club said it itself. */
export function stampOf(name: string): { year: number; term: Term } | null {
  const m = STAMP.exec(name);
  return m ? { year: Number(m[1] ?? m[4]), term: termWord(m[2] ?? m[3]) } : null;
}
/** "Spring" or "Fall" in a team name without a year. */
export function termOf(name: string): Term | null {
  const m = /\b(spring|fall|autumn)\b/i.exec(name);
  return m ? termWord(m[1]) : null;
}

export const ageOf = (age: string | null): number | null => {
  const m = /^U?(\d{1,2})$/i.exec((age ?? '').trim());
  const n = m ? Number(m[1]) : NaN;
  return n >= 4 && n <= 23 ? n : null;
};

/** The playing year the export was made for, from "U13 (01/01/01)" in the calendar-year column: 2001 + 2 x 13 = 2027. */
export function exportEndYear(cell: string, age: string | null): number | null {
  const m = /\((\d{1,2})\/(\d{1,2})\/(\d{2})\)/.exec(cell);
  const a = ageOf(age);
  if (!m || a === null) return null;
  const yy = Number(m[3]);
  return (yy >= 50 ? 1900 + yy : 2000 + yy) + 2 * a;
}

/** `assume` = the term to use when the name has none (the optional choice made for the run). null = Unknown. */
export function inferSeason(t: Pick<TeamRow, 'name' | 'age' | 'export_end_year'>, today: string, assume: Term | null = null): SeasonSpec {
  const stamp = stampOf(t.name);
  if (stamp) return seasonOf(stamp.year, stamp.term);
  const age = ageOf(t.age);
  const years = birthYearsOf(t.name);
  if (age === null || !years.length) return unknownSeason();
  const cap = t.export_end_year ?? endYearOfDay(today);
  const fit = years.map((y) => y + age).filter((e) => e <= cap);
  if (!fit.length) return unknownSeason();
  const end = Math.max(...fit);
  const term = termOf(t.name) ?? assume;
  if (!term) return unknownSeason(end);
  return seasonOf(term === 'Spring' ? end : end - 1, term);
}

/** The import's term choice: season_mode 'infer' (no fallback), 'infer:spring', 'infer:fall'. */
export const assumedTermOf = (mode: string | null | undefined): Term | null =>
  mode === 'infer:spring' ? 'Spring' : mode === 'infer:fall' ? 'Fall' : null;
export const isInferMode = (mode: string | null | undefined): boolean => mode === 'infer' || mode === 'infer:spring' || mode === 'infer:fall';
