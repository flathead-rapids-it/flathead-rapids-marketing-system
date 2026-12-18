import { birthYearsOf, endYearOfDay, exportEndYear, inferSeason } from '../../src/lib/gotsport/season-infer';

const T = (name: string, age: string | null, export_end_year: number | null = 2027) => ({ name, age, export_end_year });

describe('season of a team', () => {
  it('reads birth years from a team name', () => {
    expect(birthYearsOf('Rapids B2014AC Black')).toEqual([2014]);
    expect(birthYearsOf('FRDS B2008/09-SE')).toEqual([2008, 2009]);
    expect(birthYearsOf('FRDS B2008/2010 SE')).toEqual([2008, 2010]);
    expect(birthYearsOf('FRSC B2010/2011/2012 SE')).toEqual([2010, 2011, 2012]);
    expect(birthYearsOf('FRSC GU10-U9')).toEqual([]);
    expect(birthYearsOf('FRDS Miller - AC')).toEqual([]);
  });
  it('birth year + age group = the year the season ends', () => {
    expect(inferSeason(T('Rapids B2014AC Black', 'U13'), '2026-12-17').name).toBe('2026-27');
    expect(inferSeason(T('FRDS B2014-AC', 'U12'), '2026-12-17').name).toBe('2025-26');
    expect(inferSeason(T('FRDS B2014-AC', 'U12'), '2026-12-17')).toMatchObject({ starts_on: '2025-08-01', ends_on: '2026-07-31', unknown: false });
  });
  it('a year range takes the latest season that is not in the future', () => {
    expect(inferSeason(T('FRSC G2012/13', 'U14'), '2026-12-17').name).toBe('2026-27'); // 2026 or 2027
    expect(inferSeason(T('FRSC B2012/2013/2014 SE', 'U15'), '2026-12-17').name).toBe('2026-27'); // 2027, 2028, 2029
  });
  it('Unknown when nothing is certain, and never a guess', () => {
    for (const t of [T('FRSC GU10-U9', 'U10'), T('FRDS Miller - AC', 'U15'), T('FRDS B2015-ACAD', 'U13'), T('Rapids B2014AC', null), T('Rapids B2014AC', 'Open')]) {
      expect(inferSeason(t, '2026-12-17')).toMatchObject({ name: 'Unknown', unknown: true });
    }
  });
  it('the cap comes from the file, else from today', () => {
    expect(exportEndYear('U13 (01/01/01)', 'U13')).toBe(2027);
    expect(exportEndYear('U21 (01/01/85)', 'U21')).toBe(2027);
    expect(exportEndYear('', 'U13')).toBeNull();
    expect(inferSeason(T('B2014AC', 'U13', null), '2026-12-17').name).toBe('2026-27');
    expect(inferSeason(T('B2014AC', 'U13', null), '2026-03-01').name).toBe('Unknown'); // 2027 is in the future in March 2026
    expect(endYearOfDay('2026-07-31')).toBe(2026);
    expect(endYearOfDay('2026-08-01')).toBe(2027);
  });
});
