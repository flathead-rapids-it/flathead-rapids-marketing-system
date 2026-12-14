// A small CSV reader and writer (RFC 4180): quoted cells, doubled quotes, line breaks inside quotes, CRLF or LF, a BOM.
// No dependency: the import needs nothing more, and every limit is checked here before any row is looked at.
import { HttpError } from './errors.js';

export const CSV_LIMITS = { maxBytes: 5 * 1024 * 1024, maxRows: 5000, maxCols: 60, maxCell: 1000 };

export interface CsvFile {
  header: string[];
  /** `line` is the line in the file where the row starts (the header is line 1), for messages. */
  rows: { line: number; cells: string[] }[];
}

const tooBig = (code: string, message: string) => new HttpError(413, code, message);
const bad = (code: string, message: string) => new HttpError(400, code, message);

export function parseCsv(input: string, limits = CSV_LIMITS): CsvFile {
  if (Buffer.byteLength(input, 'utf8') > limits.maxBytes) throw tooBig('FILE_TOO_LARGE', `The file is larger than ${Math.round(limits.maxBytes / 1048576)} MB`);
  if (input.includes('\uFFFD')) throw bad('NOT_UTF8', 'The file is not UTF-8 text. In your spreadsheet, save as "CSV UTF-8".');
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;

  const records: { line: number; cells: string[] }[] = [];
  let cells: string[] = [];
  let cell = '';
  let inQuotes = false;
  let started = false; // anything seen on this record, so a blank line can be told from a record of one empty cell
  let line = 1;
  let startLine = 1;
  const endCell = () => {
    if (cell.length > limits.maxCell) throw bad('CELL_TOO_LONG', `A cell on line ${startLine} is longer than ${limits.maxCell} characters`);
    cells.push(cell);
    cell = '';
  };
  const endRecord = () => {
    endCell();
    if (cells.length > limits.maxCols) throw bad('TOO_MANY_COLUMNS', `More than ${limits.maxCols} columns on line ${startLine}`);
    if (started && !(cells.length === 1 && cells[0].trim() === '')) records.push({ line: startLine, cells });
    if (records.length > limits.maxRows + 1) throw tooBig('TOO_MANY_ROWS', `More than ${limits.maxRows} rows`);
    cells = [];
    started = false;
  };

  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (!started) { started = true; startLine = line; }
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { cell += '"'; i++; } else inQuotes = false;
      } else {
        if (c === '\n') line++;
        cell += c;
      }
      continue;
    }
    if (c === '"' && cell === '') inQuotes = true;
    else if (c === ',') endCell();
    else if (c === '\r' && text[i + 1] === '\n') continue;
    else if (c === '\n' || c === '\r') { endRecord(); line++; }
    else cell += c;
  }
  if (inQuotes) throw bad('BAD_CSV', `A quoted cell that starts on line ${startLine} never ends`);
  if (started) endRecord();

  if (!records.length) throw bad('EMPTY_FILE', 'The file has no header row');
  const header = records[0].cells.map((c) => c.trim().toLowerCase());
  return { header, rows: records.slice(1) };
}

/** A cell a spreadsheet would run as a formula. */
export const isFormulaCell = (s: string): boolean => /^[=+\-@\t\r]/.test(s);

/** One cell for OUTPUT: quoted when needed, and a leading ' in front of anything a spreadsheet would run as a formula. */
export function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? '' : String(v);
  if (isFormulaCell(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export const toCsv = (rows: unknown[][]): string => rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
