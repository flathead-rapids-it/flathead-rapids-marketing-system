/** CSV built in the browser. No API call, no dependency. */
import type { PublishedPost } from './api';
import { POST_STATUS_LABEL } from './campaigns';

export type CsvCell = string | number | null | undefined;

const FORMULA_START = /^[=+\-@\t\r]/;

/**
 * One cell. Numbers are written plain (a negative number stays -3).
 * Text that a spreadsheet would read as a formula gets a leading single quote.
 * Text with a comma, quote or line break is wrapped in quotes.
 */
export function csvCell(v: CsvCell): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : '';
  const s = FORMULA_START.test(v) ? `'${v}` : v;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Header plus rows, CRLF line ends, no BOM (see downloadCsv). */
export function toCsv(header: string[], rows: CsvCell[][]): string {
  return [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

/** The Post history rows as the page shows them. Dates are ISO text. */
export function postsCsv(posts: PublishedPost[]): string {
  return toCsv(
    ['Post ID', 'Channel', 'Result', 'Posted', 'Tried', 'Caption', 'Campaign ID', 'Meta post ID', 'Link'],
    posts.map((p) => [p.id, p.channel, POST_STATUS_LABEL[p.status] ?? p.status, p.published_at, p.created_at, p.caption, p.campaign_id, p.channel_post_id, p.permalink]),
  );
}

/** `prefix-YYYY-MM-DD.csv` using the local date. */
export function csvFilename(prefix: string, now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${prefix}-${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}.csv`;
}

/** Saves the file. The UTF-8 BOM lets Excel read accents. */
export function downloadCsv(filename: string, csv: string): void {
  const url = URL.createObjectURL(new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
