// GotSport import (People area): the API calls to /mail/v1/gotsport and the plain words for the numbers. Pure, so it tests in node.
import { ApiError, type Api } from './api';

const P = '/mail/v1/gotsport';
const enc = encodeURIComponent;

export type RunStatus = 'uploaded' | 'previewing' | 'previewed' | 'applying' | 'applied' | 'failed';
export interface GsRun {
  id: string; kind: 'players' | 'coaches' | 'teams'; filename: string | null; file_sha256: string; season_id: string; season_mode?: 'one' | 'infer' | 'infer:spring' | 'infer:fall' | null; status: RunStatus; row_count: number;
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

export type MergeField = 'first_name' | 'last_name' | 'gender' | 'birth_date';
export type MergeChoices = Partial<Record<MergeField, 'survivor' | 'other'>>;
export const MERGE_FIELDS: MergeField[] = ['first_name', 'last_name', 'gender', 'birth_date'];
export const FIELD_LABEL: Record<MergeField, string> = { first_name: 'First name', last_name: 'Last name', gender: 'Gender', birth_date: 'Date of birth' };
export interface MergeContact { id: string; address: string; label: string; is_primary: boolean; removed: boolean; opted_out: string[] }
export interface MergeProfile {
  id: string; first_name: string; last_name: string; gender: string | null; birth_date: string | null; birth_year: number | null; is_player: boolean; status: string; merged_into_id: string | null;
  source: string; created_by: string | null; created_at: string; notes: string | null; aka: string[];
  emails: MergeContact[]; phones: MergeContact[]; addresses: { id: string; text: string; removed: boolean }[];
  relationships: { id: string; relation: string; this_is: 'player' | 'contact'; other_id: string; other_name: string; started_on: string; ended_on: string | null }[];
  teams: { id: string; team_id: string; team: string; season: string | null; role: string; started_on: string; ended_on: string | null }[];
  gotsport_ids: { id: string; kind: string; ext_id: string }[];
  imports: { id: string; run_id: string; kind: string; filename: string | null; row_no: number; at: string }[];
}
export interface MergeBlocker { code: string; message: string }
export interface SuggestionDetail {
  id: string; person_a: string; person_b: string | null; reason: string; status: string; run_id: string; a: MergeProfile | null; b: MergeProfile | null;
  blockers: MergeBlocker[]; can_merge: boolean; merge: { id: string; survivor_id: string; loser_id: string; status: string; merged_at: string } | null;
}
export interface MergePlan {
  survivor_id: string; loser_id: string; plan_hash: string; blockers: MergeBlocker[]; can_merge: boolean; counts: Record<string, number>;
  fields: { field: string; survivor: unknown; other: unknown; result: unknown; how: 'same' | 'kept' | 'filled' | 'chosen_other' | 'conflict_kept' }[];
  lines: { kind: string; action: string; label: string }[];
}
export interface MergeLog {
  id: string; survivor_id: string; loser_id: string; suggestion_id: string | null; status: 'merged' | 'undone'; summary: Record<string, number>; merged_by: string; merged_at: string; undone_at: string | null;
  survivor_first: string | null; survivor_last: string | null; loser_first: string; loser_last: string;
}

/** The URL keeps the per-field answers as "first_name:other,gender:other". Unknown parts are dropped. */
export const encodeChoices = (c: MergeChoices): string | null => {
  const t = MERGE_FIELDS.filter((f) => c[f]).map((f) => `${f}:${c[f]}`).join(',');
  return t || null;
};
export function decodeChoices(t: string | null | undefined): MergeChoices {
  const out: MergeChoices = {};
  for (const part of (t ?? '').split(',')) {
    const [f, v] = part.split(':');
    if ((MERGE_FIELDS as string[]).includes(f) && (v === 'survivor' || v === 'other')) out[f as MergeField] = v;
  }
  return out;
}
/** The fields where both people have a value and the values differ: the person decides these. */
export const conflictFields = (a: MergeProfile, b: MergeProfile): MergeField[] =>
  MERGE_FIELDS.filter((f) => a[f] != null && b[f] != null && String(a[f]).trim() !== '' && String(b[f]).trim() !== '' && String(a[f]).trim().toLowerCase() !== String(b[f]).trim().toLowerCase());

export const MERGE_ACTION_TEXT: Record<string, string> = { move: 'moves to the person you keep', already_there: 'is already there, nothing to add', reopen: 'was closed there and is opened again' };
export const MERGE_COUNT_LABELS: [string, string][] = [
  ['emails_moved', 'Email addresses moved'], ['emails_duplicate', 'Email addresses already there'], ['phones_moved', 'Phone numbers moved'], ['phones_duplicate', 'Phone numbers already there'],
  ['postal_moved', 'Postal addresses moved'], ['postal_duplicate', 'Postal addresses already there'], ['relationships_moved', 'Family links moved'], ['relationships_duplicate', 'Family links already there'],
  ['recipients_moved', 'Mail links moved'], ['recipients_duplicate', 'Mail links already there'], ['roster_moved', 'Team rows moved'], ['roster_duplicate', 'Team rows already there'],
  ['gotsport_ids_moved', 'GotSport ids moved'], ['import_rows_moved', 'Import rows re-linked'], ['groups_moved', 'Group memberships moved'],
];
export const BLOCKER_HELP: Record<string, string> = {
  OWN_PARENT: 'One of them is a parent, guardian or relative of the other. Keep them separate.',
  ALREADY_MERGED: 'One of them was already merged into someone else.',
  SAME_PERSON: 'This is one record, not two.',
  NO_SECOND_PERSON: 'A row of the file was held and there is no second record. Dismiss it, or fix the person by hand.',
};

export const KIND_LABEL: Record<GsRun['kind'], string> = { players: 'Players', coaches: 'Coaches', teams: 'Teams' };
/** The order that works: teams first, then coaches (the teams file finds its coaches by email), then players. */
export const ORDER_TEXT = 'Import in this order: Teams, then Coaches, then Players. Importing the same file again changes nothing.';

/** Counts that change data, in plain words. A zero is left out of the list. */
export const CHANGE_LABELS: [string, string][] = [
  ['people_new', 'New people'], ['people_filled', 'Blank details filled in'], ['teams_new', 'New teams'], ['teams_changed', 'Teams changed'],
  ['contact_emails_added', 'Email addresses added'], ['contact_phones_added', 'Phone numbers added'], ['postal_added', 'Postal addresses added'],
  ['relationships_added', 'Parent links added'], ['roster_added', 'Added to a team'], ['roster_moved', 'Moved to another team'], ['roster_ended', 'Taken off a team'],
  ['seasons_new', 'New seasons'], ['teams_refiled', 'Teams moved to their season'], ['roster_refiled', 'Roster rows moved with them'],
  ['coach_links_added', 'Coach or manager links added'], ['coach_links_ended', 'Coach or manager links ended'], ['gs_ids_linked', 'GotSport ids linked'],
];
export const INFO_LABELS: [string, string][] = [
  ['people_matched', 'Already known (matched)'], ['possible_duplicates', 'Possible duplicates to review'], ['rows_held', 'Rows held (not applied)'],
  ['rows_error', 'Rows with errors (skipped)'], ['teams_unknown_season', 'Teams with no season in their name (filed in Unknown)'], ['staff_not_found', 'Coaches not found by email'], ['team_ids_unknown', 'Team ids not in this season'],
];
export const REASON_LABEL: Record<string, string> = {
  name_typo: 'Names one or two letters apart, same birth date and gender',
  same_name_other_birth_date: 'Same name, different birth date',
  same_birth_date_other_gender: 'Same name and birth date, different gender',
  same_name_blank_field: 'Same name, a birth date or gender is blank (row held)',
  contact_name_variant: 'Same email or phone, nearly the same name',
};

/** Teams per season, from the `season:<name>` counts a teams file makes. Newest first, Unknown last. */
export const seasonCounts = (c: Record<string, number> | null | undefined): [string, number][] =>
  Object.entries(c ?? {}).filter(([k, n]) => k.startsWith('season:') && n > 0).map(([k, n]) => [k.slice(7), n] as [string, number])
    .sort((a, b) => (a[0] === 'Unknown' ? 1 : b[0] === 'Unknown' ? -1 : b[0].localeCompare(a[0])));

/** Unknown teams whose year is known but not the term, from the `season_year_only:<year>` counts. Newest first. */
export const yearOnlyCounts = (c: Record<string, number> | null | undefined): [string, number][] =>
  Object.entries(c ?? {}).filter(([k, n]) => k.startsWith('season_year_only:') && n > 0).map(([k, n]) => [k.slice(17), n] as [string, number]).sort((a, b) => b[0].localeCompare(a[0]));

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
    suggestion: (id: string) => r<{ data: SuggestionDetail }>('GET', `${P}/suggestions/${enc(id)}`),
    mergePreview: (id: string, survivor_id: string, choices: MergeChoices) => r<{ data: MergePlan }>('POST', `${P}/suggestions/${enc(id)}/merge/preview`, { survivor_id, choices }),
    merge: (id: string, survivor_id: string, choices: MergeChoices, plan_hash: string) => r<{ data: { merge_id: string; summary: Record<string, number> } }>('POST', `${P}/suggestions/${enc(id)}/merge`, { survivor_id, choices, plan_hash }),
    merges: () => r<{ data: MergeLog[] }>('GET', `${P}/merges?limit=20`),
    undoMerge: (id: string) => r<{ data: { merge_id: string; restored: number } }>('POST', `${P}/merges/${enc(id)}/undo`, {}),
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
export async function uploadGotsport(base: string, getToken: GetToken, seasonId: string | null, filename: string, text: string, doFetch: typeof fetch = fetch, term: 'spring' | 'fall' | null = null): Promise<GsRun> {
  const url = `${base.replace(/\/$/, '')}${P}/imports?${seasonId ? `season_id=${enc(seasonId)}&` : ''}${term && !seasonId ? `term=${term}&` : ''}filename=${enc(filename)}`;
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
