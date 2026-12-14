import { CSV_LIMITS, csvCell, parseCsv, toCsv } from '../../src/lib/csv';
import { checkHeader, normPhone, readRow } from '../../src/lib/imports/rows';

describe('parseCsv', () => {
  it('reads quotes, doubled quotes, line breaks inside quotes, CRLF and a BOM', () => {
    const f = parseCsv('\uFEFFRef,First_Name,Last_Name\r\nP1,"Joey","D""oe"\r\n\r\nP2,"Ja\nne",Doe\r\n');
    expect(f.header).toEqual(['ref', 'first_name', 'last_name']);
    expect(f.rows.map((r) => r.cells)).toEqual([['P1', 'Joey', 'D"oe'], ['P2', 'Ja\nne', 'Doe']]);
    expect(f.rows[1].line).toBe(4);
  });
  it('refuses a file over the size limit, over the row limit, an open quote, bad UTF-8 and an empty file', () => {
    expect(() => parseCsv('a'.repeat(100), { ...CSV_LIMITS, maxBytes: 50 })).toThrow(/larger/);
    expect(() => parseCsv('a\n1\n2\n3', { ...CSV_LIMITS, maxRows: 2 })).toThrow(/rows/);
    expect(() => parseCsv('a\n"open')).toThrow(/never ends/);
    expect(() => parseCsv('a\n\uFFFD')).toThrow(/UTF-8/);
    expect(() => parseCsv('')).toThrow(/header/);
    expect(() => parseCsv(`a\n${'x'.repeat(CSV_LIMITS.maxCell + 1)}`)).toThrow(/longer/);
  });
});

describe('output cells', () => {
  it.each(['=1+1', '+1', '-1', '@x', '\tx'])('puts a quote in front of %p', (v) => {
    expect(csvCell(v).replace(/^"/, '')).toMatch(/^'/);
  });
  it('quotes commas and quotes, and keeps plain text', () => {
    expect(toCsv([['a,b', 'c"d', 'plain']])).toBe('"a,b","c""d",plain\r\n');
  });
});

describe('readRow', () => {
  const header = ['ref', 'first_name', 'last_name', 'birth_year', 'is_player', 'email1', 'email2', 'related_to', 'phone1', 'self_mail'];
  const read = (cells: string[]) => readRow(header, cells, 1, 2, 2026);
  const codes = (r: ReturnType<typeof read>) => r.errors.map((e) => e.code);

  it('accepts a good row and cleans it', () => {
    const r = read(['P1', ' Joey ', 'Doe', '2015', 'y', 'Joey.Doe@Example.org', '', '', '(406) 555-0123', 'y']);
    expect(r.errors).toEqual([]);
    expect(r.row).toMatchObject({ first_name: 'Joey', birth_year: 2015, is_player: true, self_mail: true, phones: ['+14065550123'] });
    expect(r.row!.emails[0].norm).toBe('joey.doe@example.org');
    expect(r.warnings.map((w) => w.code)).toContain('PHONE_NOT_TEXTABLE');
  });
  it.each([
    [['', 'Joey', 'Doe'], 'MISSING_REF'],
    [['P1', '', 'Doe'], 'MISSING_NAME'],
    [['P1', 'Joey', 'Doe', '2015-04-02'], 'BAD_BIRTH_YEAR'],
    [['P1', 'Joey', 'Doe', '2099'], 'BAD_BIRTH_YEAR'],
    [['P1', 'Joey', 'Doe', '', 'maybe'], 'BAD_YES_NO'],
    [['P1', 'Joey', 'Doe', '', '', 'not-an-email'], 'BAD_EMAIL'],
    [['P1', 'Joey', 'Doe', '', '', '', '', 'P2'], 'BAD_RELATED_TO'],
    [['P1', 'Joey', 'Doe', '', '', '', '', 'P2:uncle'], 'BAD_RELATED_TO'],
    [['=P1', 'Joey', 'Doe'], 'FORMULA_CELL'],
    [['P1', '@Joey', 'Doe'], 'FORMULA_CELL'],
    [['P1', 'Joey', 'Doe', '', '', '-cmd@example.com'], 'FORMULA_CELL'],
    [['P1', 'Joey', 'Doe', '', '', '', '', '', '=1+1'], 'FORMULA_CELL'],
    [['P1', 'Joey', 'Doe', '', '', '', '', '', '', '', 'extra'], 'TOO_MANY_CELLS'],
  ])('rejects %j with %s', (cells, code) => {
    expect(codes(read(cells as string[]))).toContain(code);
  });
  it('lets a phone start with + (it is not a formula there)', () => {
    expect(codes(read(['P1', 'Joey', 'Doe', '', '', '', '', '', '+14065550123']))).toEqual([]);
  });
  it('reports every problem of a row, not only the first', () => {
    expect(codes(read(['', '', 'Doe', '1999-01-01', 'q']))).toEqual(expect.arrayContaining(['MISSING_REF', 'MISSING_NAME', 'BAD_BIRTH_YEAR', 'BAD_YES_NO']));
  });
  it('checkHeader needs ref, first_name and last_name, and refuses a repeated column', () => {
    expect(() => checkHeader(['ref', 'first_name'])).toThrow(/last_name/);
    expect(() => checkHeader(['ref', 'first_name', 'last_name', 'ref'])).toThrow(/twice/);
    expect(checkHeader(['ref', 'first_name', 'last_name', 'shoe_size']).unknown).toEqual(['shoe_size']);
  });
  it('normPhone', () => {
    expect(normPhone('4065550123')).toBe('+14065550123');
    expect(normPhone('1-406-555-0123')).toBe('+14065550123');
    expect(normPhone('12345')).toBeNull();
  });
});
