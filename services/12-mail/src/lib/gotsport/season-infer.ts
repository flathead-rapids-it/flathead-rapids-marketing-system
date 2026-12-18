// Which season a GotSport team belongs to. The teams file has no season column, so it is read from the team itself.
//
// RULE (change it here, nowhere else):
//   A team name carries the birth year(s) of its players (B2014AC, G2012/13 SE, B2010/2011/2012 SE) and the Age column
//   says the age group (U13). Age group = season end year - birth year, so a birth year Y and age A give the season that
//   ends in year Y + A. Seasons run 1 Aug to 31 Jul and are named by both years ("2026-27" ends in 2027).
//   - A name with several birth years gives one candidate per year. The LATEST candidate that is not in the future wins.
//     "Future" means after the season the export itself was made for (read from the file's own date-of-birth columns,
//     U13 (01/01/01) = born 2001 at age 13 = 2027; if the file has no such column, the season of today's date).
//   - No birth year in the name (GU10-U9, Miller - AC), no usable age, or only candidates in the future: "Unknown".
//     Nothing is guessed from players, coaches or colours.
// shortcut: a team with a year range like B2008/09 U18 is filed in the latest season that fits (2027), not asked about.
// Upgrade to a review list if the owner finds teams filed in the wrong season.
import type { TeamRow } from './parse.js';

export const UNKNOWN_SEASON = 'Unknown';
/** The Unknown season has dates in the past and one day long, so no "current season" lookup ever picks it. */
export const UNKNOWN_DATES = { starts_on: '1900-01-01', ends_on: '1900-01-01' };

export interface SeasonSpec { name: string; starts_on: string; ends_on: string; unknown: boolean }

export const seasonOfEndYear = (end: number): SeasonSpec => ({
  name: `${end - 1}-${String(end).slice(2)}`, starts_on: `${end - 1}-08-01`, ends_on: `${end}-07-31`, unknown: false,
});
export const unknownSeason = (): SeasonSpec => ({ name: UNKNOWN_SEASON, ...UNKNOWN_DATES, unknown: true });

/** The season end year that contains a day (Aug to Dec belong to the next year). */
export const endYearOfDay = (day: string): number => Number(day.slice(0, 4)) + (Number(day.slice(5, 7)) >= 8 ? 1 : 0);

/** Birth years in a team name: 2014, 2008/09, 2010/2011/2012. Empty when there are none. */
export function birthYearsOf(name: string): number[] {
  const m = /(?<!\d)(20\d\d)((?:\/(?:20)?\d\d(?!\d))*)/.exec(name);
  if (!m) return [];
  const first = Number(m[1]);
  const rest = m[2].split('/').filter(Boolean).map((s) => (s.length === 2 ? Number(`${m[1].slice(0, 2)}${s}`) : Number(s)));
  return [first, ...rest];
}

export const ageOf = (age: string | null): number | null => {
  const m = /^U?(\d{1,2})$/i.exec((age ?? '').trim());
  const n = m ? Number(m[1]) : NaN;
  return n >= 4 && n <= 23 ? n : null;
};

/** The season the export was made for, from "U13 (01/01/01)" in the calendar-year column: 2001 + 2 x 13 = 2027. */
export function exportEndYear(cell: string, age: string | null): number | null {
  const m = /\((\d{1,2})\/(\d{1,2})\/(\d{2})\)/.exec(cell);
  const a = ageOf(age);
  if (!m || a === null) return null;
  const yy = Number(m[3]);
  return (yy >= 50 ? 1900 + yy : 2000 + yy) + 2 * a;
}

export function inferSeason(t: Pick<TeamRow, 'name' | 'age' | 'export_end_year'>, today: string): SeasonSpec {
  const age = ageOf(t.age);
  const years = birthYearsOf(t.name);
  if (age === null || !years.length) return unknownSeason();
  const cap = t.export_end_year ?? endYearOfDay(today);
  const fit = years.map((y) => y + age).filter((e) => e <= cap);
  return fit.length ? seasonOfEndYear(Math.max(...fit)) : unknownSeason();
}
