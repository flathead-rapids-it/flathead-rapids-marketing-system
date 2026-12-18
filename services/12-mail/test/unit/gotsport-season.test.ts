import { assumedTermOf, birthYearsOf, endYearOfDay, exportEndYear, inferSeason, seasonOf } from '../../src/lib/gotsport/season-infer';

const T = (name: string, age: string | null, export_end_year: number | null = 2027) => ({ name, age, export_end_year });
const TODAY = '2026-12-17';

describe('season of a team (year + Spring or Fall)', () => {
  it('reads birth years from a team name', () => {
    expect(birthYearsOf('Rapids B2014AC Black')).toEqual([2014]);
    expect(birthYearsOf('FRDS B2008/09-SE')).toEqual([2008, 2009]);
    expect(birthYearsOf('FRDS B2008/2010 SE')).toEqual([2008, 2010]);
    expect(birthYearsOf('FRSC B2010/2011/2012 SE')).toEqual([2010, 2011, 2012]);
    expect(birthYearsOf('FRSC GU10-U9')).toEqual([]);
    expect(birthYearsOf('FRDS Miller - AC')).toEqual([]);
    expect(birthYearsOf('Fall 2026 B2014AC')).toEqual([2014]); // a season stamp is not a birth year
  });

  it('seasons are two halves of a calendar year', () => {
    expect(seasonOf(2027, 'Spring')).toMatchObject({ name: '2027 Spring', year: 2027, term: 'Spring', starts_on: '2027-01-01', ends_on: '2027-06-30' });
    expect(seasonOf(2026, 'Fall')).toMatchObject({ name: '2026 Fall', year: 2026, term: 'Fall', starts_on: '2026-07-01', ends_on: '2026-12-31' });
  });

  it('year known, term not known: Unknown, with the year kept as a hint (never a guess)', () => {
    expect(inferSeason(T('Rapids B2014AC Black', 'U13'), TODAY)).toMatchObject({ name: 'Unknown', unknown: true, year: null, term: null, year_only: 2027 });
    expect(inferSeason(T('FRDS B2014-AC', 'U12'), TODAY)).toMatchObject({ name: 'Unknown', year_only: 2026 });
  });

  it('with an assumed term the year follows: Spring is in the year the playing year ends, Fall the year before', () => {
    expect(inferSeason(T('Rapids B2014AC Black', 'U13'), TODAY, 'Spring').name).toBe('2027 Spring');
    expect(inferSeason(T('Rapids B2014AC Black', 'U13'), TODAY, 'Fall').name).toBe('2026 Fall');
    expect(inferSeason(T('FRDS B2014-AC', 'U12'), TODAY, 'Spring').name).toBe('2026 Spring');
  });

  it('a term in the name wins over the assumed term', () => {
    expect(inferSeason(T('Rapids B2014AC Fall', 'U13'), TODAY, 'Spring').name).toBe('2026 Fall');
    expect(inferSeason(T('Rapids B2014AC spring', 'U13'), TODAY).name).toBe('2027 Spring');
  });

  it('a season stamp in the name is taken as it is', () => {
    expect(inferSeason(T('B2014AC Fall 2026', 'U13'), TODAY).name).toBe('2026 Fall');
    expect(inferSeason(T('2027 Spring Rapids', null), TODAY).name).toBe('2027 Spring');
  });

  it('a year range takes the latest year that is not after the export', () => {
    expect(inferSeason(T('FRSC G2012/13', 'U14'), TODAY, 'Spring').name).toBe('2027 Spring'); // 2026 or 2027
    expect(inferSeason(T('FRSC B2012/2013/2014 SE', 'U15'), TODAY, 'Spring').name).toBe('2027 Spring'); // 2027, 2028, 2029
  });

  it('Unknown when the year is not known, whatever the assumed term', () => {
    for (const t of [T('FRSC GU10-U9', 'U10'), T('FRDS Miller - AC', 'U15'), T('FRDS B2015-ACAD', 'U13'), T('Rapids B2014AC', null), T('Rapids B2014AC', 'Open')]) {
      expect(inferSeason(t, TODAY, 'Spring')).toMatchObject({ name: 'Unknown', unknown: true });
      expect(inferSeason(t, TODAY).year_only).toBeUndefined();
    }
  });

  it('the cap comes from the file, else from today', () => {
    expect(exportEndYear('U13 (01/01/01)', 'U13')).toBe(2027);
    expect(exportEndYear('U21 (01/01/85)', 'U21')).toBe(2027);
    expect(exportEndYear('', 'U13')).toBeNull();
    expect(inferSeason(T('B2014AC', 'U13', null), TODAY, 'Spring').name).toBe('2027 Spring');
    expect(inferSeason(T('B2014AC', 'U13', null), '2026-03-01', 'Spring').name).toBe('Unknown'); // 2027 is in the future in March 2026
    expect(endYearOfDay('2026-07-31')).toBe(2026);
    expect(endYearOfDay('2026-08-01')).toBe(2027);
  });

  it('the run mode carries the assumed term', () => {
    expect(assumedTermOf('infer')).toBeNull();
    expect(assumedTermOf('infer:spring')).toBe('Spring');
    expect(assumedTermOf('infer:fall')).toBe('Fall');
    expect(assumedTermOf('one')).toBeNull();
  });
});
