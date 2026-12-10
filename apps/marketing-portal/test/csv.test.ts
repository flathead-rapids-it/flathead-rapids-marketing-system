import { csvCell, csvFilename, postsCsv, toCsv } from '../lib/csv';

describe('csvCell', () => {
  it('neutralises formula starts in text', () => {
    expect(csvCell('=SUM(A1)')).toBe("'=SUM(A1)");
    expect(csvCell('+1')).toBe("'+1");
    expect(csvCell('-2')).toBe("'-2");
    expect(csvCell('@cmd')).toBe("'@cmd");
    expect(csvCell('\tx')).toBe("'\tx");
    expect(csvCell('\rx')).toBe('"\'\rx"');
  });
  it('writes numbers plain, negative too', () => {
    expect(csvCell(-3)).toBe('-3');
    expect(csvCell(12345.5)).toBe('12345.5');
    expect(csvCell(NaN)).toBe('');
  });
  it('escapes commas, quotes and line breaks', () => {
    expect(csvCell('a, "b"')).toBe('"a, ""b"""');
    expect(csvCell('x\ny')).toBe('"x\ny"');
  });
  it('writes null and undefined as empty', () => {
    expect(csvCell(null)).toBe('');
    expect(csvCell(undefined)).toBe('');
  });
  it('keeps accents and ISO dates as they are', () => {
    expect(csvCell('café')).toBe('café');
    expect(csvCell('2026-12-10T07:00:00.000Z')).toBe('2026-12-10T07:00:00.000Z');
  });
});

describe('toCsv', () => {
  it('gives only the header for an empty list', () => {
    expect(toCsv(['A', 'B'], [])).toBe('A,B\r\n');
  });
  it('joins rows', () => {
    expect(toCsv(['A', 'B'], [['x', 1], ['=y', -2]])).toBe("A,B\r\nx,1\r\n'=y,-2\r\n");
  });
});

describe('postsCsv', () => {
  const post = { id: 'p1', campaign_id: 'c1', channel: 'facebook', channel_post_id: null, asset_variant_ids: [], caption: '=HYPERLINK("x")', status: 'published', published_at: '2026-12-10T07:00:00.000Z', created_at: '2026-12-10T06:59:00.000Z', error: null } as const;
  it('exports one row per post with the caption guarded', () => {
    const out = postsCsv([{ ...post, asset_variant_ids: [] }]);
    const lines = out.trim().split('\r\n');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe('Post ID,Channel,Result,Posted,Tried,Caption,Campaign ID,Meta post ID,Link');
    expect(lines[1]).toBe('p1,facebook,Published,2026-12-10T07:00:00.000Z,2026-12-10T06:59:00.000Z,"\'=HYPERLINK(""x"")",c1,,');
  });
  it('gives only the header for no posts', () => {
    expect(postsCsv([]).trim().split('\r\n')).toHaveLength(1);
  });
});

describe('csvFilename', () => {
  it('uses the local date', () => {
    expect(csvFilename('posts', new Date(2026, 11, 5))).toBe('posts-2026-12-05.csv');
  });
});
