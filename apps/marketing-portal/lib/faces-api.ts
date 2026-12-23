// The Faces screens' calls to Asset Studio (face groups, People link, changes, erase) and Mail's people lookup.
// Pure helpers live here so they test in node; the screens are in components/faces/. Studio holds only a Mail person id:
// names come from Mail's narrow lookup (id, name, status), never from a table-wide read.
import type { Api } from './api';

const S = '/studio/v1';
const M = '/mail/v1';
const enc = encodeURIComponent;
type R = Pick<Api, 'request'>;

export type FaceTab = 'name' | 'named' | 'changes';
export const TABS: { id: FaceTab; label: string }[] = [
  { id: 'name', label: 'To name' },
  { id: 'named', label: 'Named' },
  { id: 'changes', label: 'Recent changes' },
];
export const parseTab = (v: string | null): FaceTab => (v === 'named' || v === 'changes' ? v : 'name');

export type GroupSort = 'photos' | 'newest' | 'suggested';
export const GROUP_SORTS: { id: GroupSort; label: string }[] = [
  { id: 'photos', label: 'Most photos' },
  { id: 'suggested', label: 'Has a suggestion' },
  { id: 'newest', label: 'Newest' },
];
export const parseSort = (v: string | null): GroupSort => (v === 'newest' || v === 'suggested' ? v : 'photos');
export const GROUP_PAGE = 60;

export interface Suggestion { id: string; person_id: string; score: number }
export interface GroupRow {
  face_id: string;
  thumb_url: string | null;
  created_at: string;
  photo_count: number;
  video_count: number;
  pending_count: number;
  person_id: string | null;
  linked_at: string | null;
  suggestion: Suggestion | null;
}
export interface GroupList { data: GroupRow[]; total: number; limit: number; offset: number }

export interface GroupPhoto { detection_id: string; review_state: 'confirmed' | 'pending'; media_type: 'photo' | 'video'; video: { frame_ms: number | null; first_ms: number | null; last_ms: number | null; frames_seen: number | null } | null; asset_id: string; name: string; bbox: { left: number; top: number; width: number; height: number } | null; thumb_url: string | null }
export interface GroupDetail {
  face_id: string;
  merged_into?: string;
  created_at: string;
  thumb_url: string | null;
  photos: GroupPhoto[];
  last_merge: { merge_id?: string; merged_from: string; merged_at: string; merged_by_name: string | null; moved: number } | null;
  person: { person_id: string; linked_at: string; linked_by_name: string | null } | null;
  suggestions: Suggestion[];
  pending_count: number;
  /** All photos of this face (the `photos` list is one page of them). */
  photo_total: number;
  photos_offset: number;
  photos_limit: number;
}

export interface OpRow {
  id: string;
  kind: string;
  status: string;
  person_id: string | null;
  by: string | null;
  at: string;
  count: number;
  can_undo: boolean;
  faces: { face_id: string; role: string }[];
}
export interface OpList { data: OpRow[]; total: number; limit: number; offset: number }
export interface PersonCount { person_id: string; groups: number; photos: number; videos: number }
export interface ErasePreview { groups: number; photos: number; videos: number; rek_faces: number; mixed_groups: number }
export interface PersonPhoto { asset_id: string; name: string; media_type: 'photo' | 'video'; video: { frame_ms: number | null; first_ms: number | null; last_ms: number | null } | null; thumb_url: string | null }
export interface PersonPhotos { photos: PersonPhoto[]; total: number; videos: number; groups: number; offset: number; limit: number }
export interface PersonName { id: string; first_name: string; last_name: string; status: string; merged_into_id: string | null }

export function qs(p: Record<string, string | number | null | undefined>): string {
  const e = Object.entries(p).filter(([, v]) => v !== null && v !== undefined && v !== '');
  return e.length ? `?${e.map(([k, v]) => `${enc(k)}=${enc(String(v))}`).join('&')}` : '';
}

export function facesApi(api: R) {
  const r = api.request;
  return {
    groups: (f: { state?: string; sort?: string; q?: string; person?: string; offset?: number }) => r<GroupList>('GET', `${S}/face-groups${qs(f)}`),
    /** One face with a page of its photos (60). Ask again with offset = how many you already have. */
    group: (id: string, offset = 0) => r<{ data: GroupDetail }>('GET', `${S}/faces/${enc(id)}${qs({ offset: offset || undefined })}`),
    attach: (id: string, personId: string, suggestionId?: string) =>
      r<{ data: { op_id: string; confirmed: number } }>('POST', `${S}/faces/${enc(id)}/attach`, { person_id: personId, ...(suggestionId ? { suggestion_id: suggestionId } : {}) }),
    detach: (id: string) => r<{ data: { op_id: string } }>('POST', `${S}/faces/${enc(id)}/detach`, {}),
    confirm: (id: string) => r<{ data: { confirmed: number } }>('POST', `${S}/faces/${enc(id)}/confirm`, {}),
    rejectSuggestion: (id: string, sid: string) => r<unknown>('POST', `${S}/faces/${enc(id)}/suggestions/${enc(sid)}/reject`, {}),
    splitOut: (id: string, detectionIds: string[]) => r<{ data: { face_id: string; moved: number; op_id: string } }>('POST', `${S}/faces/${enc(id)}/split-out`, { detection_ids: detectionIds }),
    merge: (id: string, from: string) => r<{ data: { merge_id: string; moved: number } }>('POST', `${S}/faces/${enc(id)}/merge`, { from }),
    ops: (offset = 0) => r<OpList>('GET', `${S}/face-ops${qs({ offset })}`),
    undo: (opId: string) => r<{ data: { moved: number; skipped: number } }>('POST', `${S}/face-ops/${enc(opId)}/undo`, {}),
    people: () => r<{ data: PersonCount[] }>('GET', `${S}/face-people`),
    erasePreview: (personId: string, also: string[]) => r<{ data: ErasePreview }>('GET', `${S}/face-people/${enc(personId)}/erase-preview${qs({ also: also.join(',') })}`),
    erase: (personId: string, confirmGroups: number, also: string[]) =>
      r<{ data: { op_id: string; status: 'applying' | 'applied'; groups?: number; detections?: number; rek_faces?: number } }>('POST', `${S}/face-people/${enc(personId)}/erase`, { confirm_groups: confirmGroups, also }),
    op: (id: string) => r<{ data: { id: string; kind: string; status: string } }>('GET', `${S}/face-ops/${enc(id)}`),
    deleteGroup: (id: string) => r<unknown>('DELETE', `${S}/faces/${enc(id)}`),
    /** One person's photos and videos, 60 a page (named, confirmed faces; the server follows People merges). */
    personPhotos: (personId: string, offset = 0) => r<{ data: PersonPhotos }>('GET', `${S}/face-people/${enc(personId)}/photos${qs({ offset: offset || undefined })}`),
    /** The stored person ids behind one person (themself and merged-in people that carry a link), for the Library filter. */
    personIds: (personId: string) => r<{ data: { ids: string[] } }>('GET', `${S}/face-people/${enc(personId)}/ids`),
    /** Names for person ids (Mail's narrow lookup, 50 per call). */
    names: (ids: string[]) => r<{ data: PersonName[] }>('GET', `${M}/people/lookup${qs({ ids: ids.join(',') })}`),
    /** People merged into `id`, a page of 200 at a time (ask again with offset while a page comes back full). */
    mergedInto: (id: string, offset = 0) => r<{ data: PersonName[] }>('GET', `${M}/people/lookup${qs({ merged_into: id, limit: MERGED_PAGE, offset: offset || undefined })}`),
  };
}

export const NAME_BATCH = 50;

/** Asks Mail for the names it does not already have. Returns the new rows. Unknown ids simply do not come back. */
export async function fetchNames(api: ReturnType<typeof facesApi>, ids: string[], have: ReadonlyMap<string, PersonName>): Promise<PersonName[]> {
  const need = [...new Set(ids)].filter((id) => !have.has(id));
  const out: PersonName[] = [];
  for (let i = 0; i < need.length; i += NAME_BATCH) out.push(...(await api.names(need.slice(i, i + NAME_BATCH))).data);
  return out;
}

/** "Last, First" for a row; a merged-away person shows the person they became; an id with no row is "Unknown person". */
export function displayName(id: string | null | undefined, names: ReadonlyMap<string, PersonName>): string {
  if (!id) return 'Not named';
  let p = names.get(id);
  for (let hop = 0; p && p.merged_into_id && hop < 5; hop++) p = names.get(p.merged_into_id) ?? p;
  return p ? `${p.first_name} ${p.last_name}`.trim() : 'Unknown person';
}

/** The person id a link points at, after following a People merge when the target is known. */
export function livePersonId(id: string, names: ReadonlyMap<string, PersonName>): string {
  let cur = id;
  for (let hop = 0; hop < 5; hop++) {
    const p = names.get(cur);
    if (!p?.merged_into_id) return cur;
    cur = p.merged_into_id;
  }
  return cur;
}

export const OP_LABEL: Record<string, string> = {
  merge: 'Merged two faces', split: 'Split photos out', attach: 'Named a face', detach: 'Took the name off', confirm: 'Confirmed new photos', person_erase: 'Deleted a person\'s face data', group_delete: 'Deleted a face', undo: 'Undid a change',
};
export const opLabel = (k: string) => OP_LABEL[k] ?? k;

/** Plain words for what the server refused. */
export const REFUSAL: Record<string, string> = {
  BUSY: 'Another change on this face is still running. Try again in a minute.',
  ALREADY_LINKED: 'This face is already attached to a person. Take the name off first.',
  CHANGED_SINCE: 'Something changed after this. Undo the newer change first.',
  TOO_OLD: 'Too old to undo.',
  NOT_UNDOABLE: 'This kind of change cannot be undone.',
  DIFFERENT_PEOPLE: 'These two are attached to different people. Take one name off first.',
  NOT_SAME: 'Staff said these two are not the same person.',
  SAME_PHOTO: 'These two faces are in the same photo, so they are different people.',
};

/** Faces to tick for a merge: the first is kept, the rest are folded into it. */
export const mergePlan = (ticked: string[]): { keep: string; from: string[] } | null => (ticked.length >= 2 ? { keep: ticked[0], from: ticked.slice(1) } : null);

/** Mail's page size for the merged-into lookup. */
export const MERGED_PAGE = 200;

/** The most person ids one erase may carry (the person and every id they were known by). */
export const MAX_PERSON_IDS = 500;

/**
 * Every id a person was known by: the person, the people merged into them, the people merged into those, and so on until nothing new
 * turns up (a chain A into B into C is common; review B1). Throws when it gets past MAX_PERSON_IDS rather than delete part of a person.
 */
export async function allIdsOf(api: Pick<ReturnType<typeof facesApi>, 'mergedInto'>, personId: string): Promise<string[]> {  // The server follows the chain itself too (review M-C); this list only makes the screen's own numbers right.
  const seen = new Set<string>([personId]);
  let frontier = [personId];
  while (frontier.length) {
    const next: string[] = [];
    for (const id of frontier) {
      for (let offset = 0; ; offset += MERGED_PAGE) {
        const page = (await api.mergedInto(id, offset)).data;
        for (const p of page) {
          if (!seen.has(p.id)) (seen.add(p.id), next.push(p.id));
        }
        if (seen.size > MAX_PERSON_IDS) throw new Error('This person was merged from too many records to delete in one go.');
        if (page.length < MERGED_PAGE) break; // a full page is not the end of the list
      }
    }
    frontier = next;
  }
  return [...seen];
}

/** 12000 -> "0:12", 3723000 -> "1:02:03". Time in a video, for people. */
export function clock(ms: number): string {
  const t = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = String(t % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

/** What to say under a video tile: when the person is in it. Videos are sampled, so it says "seen", never "all of it". */
export function videoNote(v: NonNullable<GroupPhoto['video']>): string {
  const at = v.frame_ms ?? v.first_ms;
  const first = v.first_ms !== null ? `, first ${clock(v.first_ms)}` : '';
  const span = v.first_ms !== null && v.last_ms !== null && v.last_ms > v.first_ms ? `, last ${clock(v.last_ms)}` : '';
  return at === null ? 'Seen in this video' : `Seen at ${clock(at)}${first && v.first_ms !== at ? first : ''}${span}`;
}

/** "11 photos, 2 videos" (a part that is 0 is left out; both 0 is "no photos"). */
export function countsLine(photos: number, videos: number): string {
  const p = `${photos} photo${photos === 1 ? '' : 's'}`;
  const v = `${videos} video${videos === 1 ? '' : 's'}`;
  return videos === 0 ? p : photos === 0 ? v : `${p}, ${v}`;
}

/** ?t=<seconds> in the address: a whole number of seconds, 0 to 6 hours, else nothing. */
export function secondsParam(v: string | null): number | undefined {
  const n = v === null ? NaN : Number(v);
  return Number.isFinite(n) && n > 0 && n <= 21600 ? Math.floor(n) : undefined;
}

/** Photos per page on the People page (the server's page size). */
export const PERSON_PHOTO_PAGE = 60;

/** ?page=<n> (0 based) in the address: a whole number, 0 or more. */
export const pageParam = (v: string | null): number => Math.min(100000, Math.max(0, Number.parseInt(v ?? '0', 10) || 0));

/** The Library link for one tile: a video opens at the time the person is in it. */
export function libraryHref(p: Pick<PersonPhoto, 'asset_id' | 'video'>): string {
  const t = p.video ? secondsParam(String((p.video.frame_ms ?? p.video.first_ms ?? 0) / 1000)) : undefined;
  return `/library/?asset=${encodeURIComponent(p.asset_id)}${t ? `&t=${t}` : ''}`;
}

/** The Faces screen for one person (their face groups). */
export const facesHref = (personId: string): string => `/faces/?tab=named&person=${encodeURIComponent(personId)}`;

/** Most ids the Library filter sends (the catalog accepts 100). */
export const MAX_LIBRARY_PEOPLE = 100;

/**
 * The person ids to put in the Library's ?person=: each picked person plus the people merged into them that carry a link
 * (a face named before a People merge still points at the old id). The server follows the merge chain. Throws rather
 * than send half a list.
 */
export async function expandPeople(api: Pick<ReturnType<typeof facesApi>, 'personIds'>, picked: string[], cache?: Map<string, string[]>): Promise<string[]> {
  const out = new Set<string>();
  await Promise.all(
    picked.map(async (id) => {
      let ids = cache?.get(id);
      if (!ids) {
        ids = (await api.personIds(id)).data.ids;
        cache?.set(id, ids);
      }
      ids.forEach((x) => out.add(x));
      out.add(id);
    })
  );
  return [...out].slice(0, MAX_LIBRARY_PEOPLE);
}
