// GotSport import (People area): the API calls to /mail/v1/gotsport and the plain words for the numbers. Pure, so it tests in node.
import { ApiError, type Api } from './api';

const P = '/mail/v1/gotsport';
const enc = encodeURIComponent;

export type RunStatus = 'uploaded' | 'previewing' | 'previewed' | 'applying' | 'applied' | 'failed';
export interface GsRun {
  id: string; kind: 'players' | 'coaches' | 'teams'; filename: string | null; file_sha256: string; season_id: string; status: RunStatus; row_count: number;
  file_notes: { lines?: number; lines_joined?: number; unused_columns?: string[]; same_file_applied_in_run?: string | null };
  preview_counts: Record<string, number> | null; preview_hash: string | null; applied_counts: Record<string, number>; last_error: string | null;
  uploaded_by: string; uploaded_at: string; previewed_at: string | null; applied_by: string | null; applied_at: string | null;
}
export interface GsProblem { row_no: number; ref: string | null; label: string | null; outcome: string | null; error: string | null; issues: { code: string; message: string }[] }
export interface GsRunDetail extends GsRun { counts: Record<string, number>; counts_from: string; rows_processed: number; changes_total: number; problems: GsProblem[] }
export interface GsStep { import_id: string; status: string; done: boolean; counts?: Record<string, number>; applied_counts?: Record<string, number>; preview_hash?: string }
export interface GsSuggestion {
  id: string; reason: string; status: string; run_id: string; person_a: string; person_b: string | null;
  a_first: string | null; a_last: string | null; a_dob: string | null; b_first: string | null; b_last: string | null; b_dob: string | null;
}

export const KIND_LABEL: Record<GsRun['kind'], string> = { players: 'Players', coaches: 'Coaches', teams: 'Teams' };
/** The order that works: teams first, then coaches (the teams file finds its coaches by email), then players. */
export const ORDER_TEXT = 'Import in this order: Teams, then Coaches, then Players. Importing the same file again changes nothing.';

/** Counts that change data, in plain words. A zero is left out of the list. */
export const CHANGE_LABELS: [string, string][] = [
  ['people_new', 'New people'], ['people_filled', 'Blank details filled in'], ['teams_new', 'New teams'], ['teams_changed', 'Teams changed'],
  ['contact_emails_added', 'Email addresses added'], ['contact_phones_added', 'Phone numbers added'], ['postal_added', 'Postal addresses added'],
  ['relationships_added', 'Parent links added'], ['roster_added', 'Added to a team'], ['roster_moved', 'Moved to another team'], ['roster_ended', 'Taken off a team'],
  ['coach_links_added', 'Coach or manager links added'], ['coach_links_ended', 'Coach or manager links ended'], ['gs_ids_linked', 'GotSport ids linked'],
];
export const INFO_LABELS: [string, string][] = [
  ['people_matched', 'Already known (matched)'], ['possible_duplicates', 'Possible duplicates to review'], ['rows_held', 'Rows held (not applied)'],
  ['rows_error', 'Rows with errors (skipped)'], ['staff_not_found', 'Coaches not found by email'], ['team_ids_unknown', 'Team ids not in this season'],
];
export const REASON_LABEL: Record<string, string> = {
  name_typo: 'Names one or two letters apart, same birth date and gender',
  same_name_other_birth_date: 'Same name, different birth date',
  same_birth_date_other_gender: 'Same name and birth date, different gender',
  same_name_blank_field: 'Same name, a birth date or gender is blank (row held)',
  contact_name_variant: 'Same email or phone, nearly the same name',
};

export const countRows = (c: Record<string, number> | null | undefined, labels: [string, string][], keepZero = false): [string, number][] =>
  labels.map(([k, l]) => [l, c?.[k] ?? 0] as [string, number]).filter(([, n]) => keepZero || n > 0);

export function gotsportApi(api: Pick<Api, 'request'>) {
  const r = api.request;
  return {
    runs: () => r<{ data: GsRun[] }>('GET', `${P}/imports?limit=100`),
    run: (id: string) => r<{ data: GsRunDetail }>('GET', `${P}/imports/${enc(id)}?limit=200`),
    preview: (id: string, restart = false) => r<{ data: GsStep }>('POST', `${P}/imports/${enc(id)}/preview`, restart ? { restart: true } : {}),
    apply: (id: string, body: object) => r<{ data: GsStep }>('POST', `${P}/imports/${enc(id)}/apply`, body),
    suggestions: () => r<{ data: GsSuggestion[] }>('GET', `${P}/suggestions?status=open&limit=200`),
    dismiss: (id: string) => r<{ data: { id: string } }>('POST', `${P}/suggestions/${enc(id)}/dismiss`, {}),
  };
}
export type GsApi = ReturnType<typeof gotsportApi>;

/** Calls preview until the API says done (a call works for about 20 s). */
export async function previewUntilDone(api: Pick<GsApi, 'preview'>, id: string, onStep?: (s: GsStep, calls: number) => void, maxCalls = 100): Promise<GsStep> {
  let last = (await api.preview(id)).data;
  let calls = 1;
  onStep?.(last, calls);
  while (!last.done && calls < maxCalls) { last = (await api.preview(id)).data; calls += 1; onStep?.(last, calls); }
  return last;
}

/** Calls apply until done. The first call carries the hash of the preview the person looked at. */
export async function applyUntilDone(api: Pick<GsApi, 'apply'>, id: string, preview_hash: string, onStep?: (s: GsStep, calls: number) => void, maxCalls = 300): Promise<GsStep> {
  let last = (await api.apply(id, { preview_hash })).data;
  let calls = 1;
  onStep?.(last, calls);
  while (!last.done && calls < maxCalls) { last = (await api.apply(id, {})).data; calls += 1; onStep?.(last, calls); }
  return last;
}

const NO_NET = 'No connection, or the server was busy. Check your network and try again.';
type GetToken = (forceRefresh?: boolean) => Promise<string | undefined>;

/** Sends the CSV text. The shared client sends JSON only, so this uses fetch with the same token rule. */
export async function uploadGotsport(base: string, getToken: GetToken, seasonId: string, filename: string, text: string, doFetch: typeof fetch = fetch): Promise<GsRun> {
  const url = `${base.replace(/\/$/, '')}${P}/imports?season_id=${enc(seasonId)}&filename=${enc(filename)}`;
  const send = async (bearer: string) => {
    try { return await doFetch(url, { method: 'POST', headers: { 'Content-Type': 'text/csv', Authorization: `Bearer ${bearer}` }, body: text }); } catch { throw new ApiError(NO_NET, 0, 'NETWORK'); }
  };
  const token = await getToken();
  if (!token) throw new ApiError('Your sign-in has ended. Sign in again.', 401, 'SIGNED_OUT');
  let res = await send(token);
  if (res.status === 401) { const fresh = await getToken(true); if (fresh) res = await send(fresh); }
  if (!res.ok) {
    const d = await res.json().catch(() => ({}));
    throw new ApiError(`${d.message ?? 'Something went wrong. Try again.'} (${res.status})`, res.status, d.code);
  }
  return (await res.json()).data as GsRun;
}
