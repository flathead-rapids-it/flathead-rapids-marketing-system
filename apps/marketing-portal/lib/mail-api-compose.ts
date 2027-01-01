// Create flow (PR 6): the calls and the plain rules behind the Start step and the checklist. A new file on purpose
// (lib/mail-api.ts has another owner). Pure parts test in node; the calls take a request function, so a test can fake it.
// Nothing here starts or schedules a send. Only components/mail/SendActions.tsx does that.

import type { Api } from './api';
import {
  contentBody, mailApi, parseKind, skipReasonText, slotNames,
  type AudChoice, type Blocker, type Content, type ContentVersion, type Kind, type Lint, type Review, type Send,
} from './mail-api';
import { contentVersions } from './mail-api-templates';

const P = '/mail/v1';
const enc = encodeURIComponent;
type Req = Pick<Api, 'request'>;

// ---- The checklist rows and the open row in the address ----

export const EDIT_STEPS = ['to', 'from', 'subject', 'content', 'test', 'schedule'] as const;
export type EditStep = (typeof EDIT_STEPS)[number];
export const STEP_LABEL: Record<EditStep, string> = { to: 'To', from: 'From', subject: 'Subject', content: 'Content', test: 'Test', schedule: 'Schedule' };
export const parseEditStep = (v: string | null | undefined): EditStep | null => ((EDIT_STEPS as readonly string[]).includes(v ?? '') ? (v as EditStep) : null);

export type RowState = 'todo' | 'done' | 'problem' | 'info';
export interface Row { key: EditStep; label: string; state: RowState; value: string }
export const STATE_LABEL: Record<RowState, string> = { todo: 'To do', done: 'Done', problem: 'Problem', info: 'Next' };

export interface RowInput {
  send: Send;
  /** Plain text of the audience: "Group U12 parents" or null while it loads. */
  audience: string | null;
  /** Addresses that would be mailed (from the review), null while it loads. */
  count: number | null;
  skipped: Record<string, number> | undefined;
  /** People in the audience with no address to mail, and who the audience sends to (contacts, subjects, both). */
  noAddress?: number;
  deliverTo?: string;
  /** "Rapids News <news@...>" or null when the sender is unknown or switched off. */
  sender: string | null;
  senderBlocked: boolean;
  /** The newest check of the words (the preview's, else the saved version's). */
  lint: Lint | null;
  /** True when the last save cleared a test that had been sent. */
  testCleared: boolean;
  /** `?date=YYYY-MM-DD` from the calendar, or null. */
  date: string | null;
  /** True when the message that holds the words could not be found, so they cannot be edited here. */
  noWords?: boolean;
}

const isSubject = (code: string) => /^SUBJECT/.test(code);

/** The six rows in order. Schedule is never "done": the time is chosen in the Review window (SendActions). */
export function checklistRows(i: RowInput): Row[] {
  const s = i.send;
  const lint = i.lint;
  const subjectBad = !!lint?.errors.some((e) => isSubject(e.code));
  const otherErrors = lint ? lint.errors.filter((e) => !isSubject(e.code)) : [];
  const skip = Object.entries(i.skipped ?? {}).map(([k, n]) => `${n} ${skipReasonText(k).toLowerCase()}`).join(', ');
  const zeroWhy = [
    skip ? `skipped: ${skip}` : '',
    i.noAddress ? `${i.noAddress} ${i.noAddress === 1 ? 'person has' : 'people have'} no address to mail${i.deliverTo === 'contacts' ? ', and this audience sends to the parents and guardians linked to players, not to the people themselves' : ''}` : '',
  ].filter(Boolean).join('; ').replace(/^(.)/, ' ($1') .replace(/(.)$/, '$1)');
  const to: Row = i.count === null
    ? { key: 'to', label: STEP_LABEL.to, state: 'todo', value: i.audience ? `${i.audience}, counting…` : 'Counting…' }
    : i.count > 0
      ? { key: 'to', label: STEP_LABEL.to, state: 'done', value: `${i.audience ?? 'Audience'}: ${i.count} ${i.count === 1 ? 'address' : 'addresses'}${skip ? ` (skipped: ${skip})` : ''}` }
      : { key: 'to', label: STEP_LABEL.to, state: 'problem', value: `${i.audience ?? 'Audience'}: nobody would get this${zeroWhy}` };
  const from: Row = i.sender && !i.senderBlocked
    ? { key: 'from', label: STEP_LABEL.from, state: 'done', value: i.sender }
    : { key: 'from', label: STEP_LABEL.from, state: i.sender ? 'problem' : 'todo', value: i.sender ? `${i.sender}: this From address cannot be used for this kind of email` : 'Pick a From address' };
  const hasSubject = !!s.subject.trim();
  const subject: Row = hasSubject && !subjectBad
    ? { key: 'subject', label: STEP_LABEL.subject, state: 'done', value: s.subject }
    : { key: 'subject', label: STEP_LABEL.subject, state: hasSubject ? 'problem' : 'todo', value: hasSubject ? s.subject : 'Empty' };
  const content: Row = i.noWords
    ? { key: 'content', label: STEP_LABEL.content, state: 'problem', value: 'The words of this email cannot be opened here. Start a new email from a template instead.' }
    : !lint
    ? { key: 'content', label: STEP_LABEL.content, state: 'todo', value: 'Checking…' }
    : otherErrors.length
      ? { key: 'content', label: STEP_LABEL.content, state: 'problem', value: `${otherErrors.length} ${otherErrors.length === 1 ? 'problem' : 'problems'} to fix: ${otherErrors[0].message}` }
      : { key: 'content', label: STEP_LABEL.content, state: 'done', value: `Checks: ${lint.errors.length} errors, ${lint.warnings.length} ${lint.warnings.length === 1 ? 'tip' : 'tips'}` };
  const test: Row = s.test_sent_at
    ? { key: 'test', label: STEP_LABEL.test, state: 'done', value: `Test sent ${new Date(s.test_sent_at).toLocaleString()}` }
    : { key: 'test', label: STEP_LABEL.test, state: 'todo', value: i.testCleared ? 'You changed the email after the last test. Send a new test.' : 'Send a test to yourself. It is required before sending.' };
  const schedule: Row = { key: 'schedule', label: STEP_LABEL.schedule, state: 'info', value: i.date ? `You picked ${i.date} on the calendar. Choose the time in Review.` : 'Send now, or pick a date and time in Review.' };
  return [to, from, subject, content, test, schedule];
}

/** The rows that stop "Review and send": everything except Schedule. */
export const missingRows = (rows: Row[]): Row[] => rows.filter((r) => r.state !== 'info' && r.state !== 'done');
export const missingText = (rows: Row[]): string => { const m = missingRows(rows); return m.length ? `Missing: ${m.map((r) => r.label).join(', ')}` : ''; };

// ---- Start step: what is in the address ----

export interface StartParams { template: string | null; blank: boolean; from: string | null; date: string | null }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** `?template=<message id>|blank&from=<email id>&date=YYYY-MM-DD`. A value that is not shaped right counts as missing. */
export function parseStartParams(q: { template: string | null; from: string | null; date: string | null }): StartParams {
  const from = q.from && UUID.test(q.from) ? q.from : null;
  const blank = !from && q.template === 'blank';
  const template = !from && q.template && UUID.test(q.template) ? q.template : null;
  return { template, blank, from, date: q.date && DAY.test(q.date) ? q.date : null };
}

export const audienceValue = (a: AudChoice | null): string => (a ? `${a.kind}:${a.id}` : '');
/** The audience body of POST and PATCH /sends: exactly one of group_id or segment_id. */
export const audienceBody = (a: AudChoice): Record<string, string> => ({ [a.kind === 'group' ? 'group_id' : 'segment_id']: a.id });
/** The group or segment a draft was made from. A draft made from a rule has none. */
export const audienceOf = (s: Pick<Send, 'audience'>): AudChoice | null => {
  const src = s.audience.source;
  return src?.group_id ? { kind: 'group', id: src.group_id } : src?.segment_id ? { kind: 'segment', id: src.segment_id } : null;
};
export const sameAudience = (a: AudChoice | null, b: AudChoice | null) => a?.kind === b?.kind && a?.id === b?.id;

export const PURPOSE_MIN = 5;
/** Why a Start form cannot be sent yet, or null. */
export function startProblem(f: { name: string; type: Kind; purpose: string; hasSource: boolean; hasLayout: boolean; sender: string | null; audience: AudChoice | null; layoutKind?: Kind | null }): string | null {
  if (!f.name.trim()) return 'Give the email a name.';
  if (f.type === 'guaranteed' && f.purpose.trim().length < PURPOSE_MIN) return `Say why everyone must get this (at least ${PURPOSE_MIN} characters).`;
  if (!f.hasSource) return 'Pick a template, a past email, or start blank.';
  if (!f.hasLayout) return 'Pick a layout for the blank email.';
  if (f.layoutKind && f.layoutKind !== f.type) return `This template uses a ${f.layoutKind} layout. Switch the type back, or pick another template.`;
  if (!f.sender) return 'Pick a From address.';
  if (!f.audience) return 'Pick who gets it.';
  return null;
}

// ---- Calls ----

export interface EditBody { name?: string; sender_id?: string; content_version_id?: string; audience?: Record<string, string>; purpose?: string }
/** PATCH /sends/:id (PR 0). Send only the keys that changed. A guaranteed email never gets an empty purpose (the service answers 400). */
export const editSend = (api: Req, id: string, body: EditBody) => api.request<{ data: Send; problems: Blocker[] }>('PATCH', `${P}/sends/${enc(id)}`, body);

export interface Words { subject: string; preheader: string; slots: Record<string, string> }
export const wordsOf = (v: ContentVersion): Words => ({ subject: v.subject, preheader: v.preheader, slots: { ...(v.body?.slots ?? {}) } });
export const namesOf = (v: ContentVersion | null): string[] => Object.keys(v?.body?.slots ?? {});
export const sameWords = (a: Words, b: Words, names: string[]) => a.subject === b.subject && a.preheader === b.preheader && names.every((n) => (a.slots[n] ?? '') === (b.slots[n] ?? ''));

export interface Copy { content: Content; version: ContentVersion }

/** A new message with one saved version of these words. The Start step names it "Email: <name>" and hides it; Save as template does not hide it. */
export async function makeCopy(api: Req, contentName: string, layoutVersionId: string, words: Words, names: string[]): Promise<Copy> {
  const m = mailApi(api);
  const content = (await m.createContent(contentName.trim().slice(0, 160))).data;
  const version = (await m.saveContentVersion(content.id, { ...contentBody({ ...words, names }), email_template_version_id: layoutVersionId })).data;
  return { content, version };
}

export interface StartInput {
  name: string; type: Kind; senderId: string; audience: AudChoice; purpose: string;
  layoutVersionId: string; words: Words; names: string[];
}
export interface StartMemo { copy?: Copy; hidden?: boolean }

/**
 * Create and continue. Step 1: the message copy and its version. Step 2: hide the copy (a failure here does not stop the draft).
 * Step 3: POST /sends. `memo` is kept by the caller: after a failed step 3 a retry reuses the copy and does not make another.
 */
export async function startEmail(api: Req, input: StartInput, memo: StartMemo): Promise<{ send: Send; contentId: string; problems: Blocker[] }> {
  const m = mailApi(api);
  if (!memo.copy) memo.copy = await makeCopy(api, `Email: ${input.name.trim()}`, input.layoutVersionId, input.words, input.names);
  if (!memo.hidden) { try { await m.archiveContent(memo.copy.content.id, true); memo.hidden = true; } catch { /* the library shows one extra row; the draft still works */ } }
  const r = await m.createSend({
    name: input.name.trim(), type: input.type, sender_id: input.senderId, content_version_id: memo.copy.version.id, audience: audienceBody(input.audience),
    ...(input.type === 'guaranteed' ? { purpose: input.purpose.trim() } : {}),
  });
  return { send: r.data, contentId: memo.copy.content.id, problems: r.problems };
}

export interface Changes {
  name?: string; senderId?: string; audience?: AudChoice; purpose?: string;
  /** New words. They are saved as one new version of the email's own message, then the draft points at it. */
  words?: Words & { names: string[] };
}
/** `contentId` is the message the words now live in (a new own copy when the found message was shared). */
export interface Saved { send: Send; problems: Blocker[]; version: ContentVersion | null; testCleared: boolean; contentId: string }

/** True for a message the Start step made for one email: hidden and named "Email: ...". Anything else (a library template) is shared. */
export const isOwnCopy = (c: Pick<Content, 'archived' | 'name'>): boolean => c.archived && c.name.startsWith('Email: ');

/**
 * Save what changed: the words first (one new version), then one PATCH with only the keys that changed.
 * Words found in a message that is not this email's own copy (a library template, from an old wizard draft) go to a new own copy,
 * so "Changes here will not change the template" holds.
 */
export async function saveChanges(api: Req, send: Send, content: Pick<Content, 'id' | 'archived' | 'name'>, layoutVersionId: string, ch: Changes): Promise<Saved> {
  const m = mailApi(api);
  let version: ContentVersion | null = null;
  let contentId = content.id;
  if (ch.words && !isOwnCopy(content)) {
    const copy = await makeCopy(api, `Email: ${(ch.name ?? send.name).trim()}`, layoutVersionId, ch.words, ch.words.names);
    try { await m.archiveContent(copy.content.id, true); } catch { /* shows as one extra library row; the draft still works */ }
    version = copy.version; contentId = copy.content.id;
  } else if (ch.words) version = (await m.saveContentVersion(contentId, { ...contentBody(ch.words), email_template_version_id: layoutVersionId })).data;
  const body: EditBody = {};
  if (ch.name !== undefined) body.name = ch.name.trim();
  if (ch.senderId) body.sender_id = ch.senderId;
  if (ch.audience) body.audience = audienceBody(ch.audience);
  if (ch.purpose !== undefined && send.type === 'guaranteed') body.purpose = ch.purpose.trim();
  if (version) body.content_version_id = version.id;
  if (!Object.keys(body).length) return { send, problems: [], version, testCleared: false, contentId };
  const r = await editSend(api, send.id, body);
  return { send: r.data, problems: r.problems, version, testCleared: !!send.test_sent_at && !r.data.test_sent_at, contentId };
}

const FIND_LIMIT = 40;
/**
 * The message that holds a draft's words. A send stores only the version id, so look for the message that has that version:
 * the hint first (`?content=`), then per-email copies ("Email: ..."), then the rest, at most 40, four at a time.
 * Versions never change, so a draft that shares a version with another email (Duplicate) still finds it safely.
 */
export async function findContent(api: Req, send: Pick<Send, 'content_version_id'>, hint: string | null): Promise<(Copy & { versions: ContentVersion[] }) | null> {
  const m = mailApi(api);
  const check = async (c: Content) => {
    try {
      const versions = (await contentVersions(api, c.id)).data;
      const version = versions.find((v) => v.id === send.content_version_id);
      return version ? { content: c, version, versions } : null;
    } catch { return null; }
  };
  if (hint) {
    try { const c = (await m.content(hint)).data.content; const f = await check(c); if (f) return f; } catch { /* fall through to the search */ }
  }
  // One call: the service names the message that holds the version. An older service answers 404; the search below still works.
  try {
    const cv = await api.request<{ data: { content_id: string } }>('GET', `${P}/content-versions/${enc(send.content_version_id)}`);
    if (cv.data.content_id !== hint) { const f = await check((await m.content(cv.data.content_id)).data.content); if (f) return f; }
  } catch { /* fall through to the search */ }
  const all = (await m.contents(true)).data.filter((c) => c.current_version > 0 && c.id !== hint);
  const ordered = [...all.filter((c) => c.name.startsWith('Email: ')), ...all.filter((c) => !c.name.startsWith('Email: '))].slice(0, FIND_LIMIT);
  for (let i = 0; i < ordered.length; i += 4) {
    const found = (await Promise.all(ordered.slice(i, i + 4).map(check))).find(Boolean);
    if (found) return found;
  }
  return null;
}

/**
 * True when a click on this link would move to another page of the portal (client navigation, which `beforeunload` never sees).
 * A new tab, a download, a modifier key, an external address and a change of the query only (same path) are not "leaving".
 */
export function leavesPage(link: { href: string; target?: string | null; download?: boolean } | null, here: string, modified = false): boolean {
  if (!link || modified || link.download || (link.target && link.target !== '_self')) return false;
  try {
    const to = new URL(link.href, here); const from = new URL(here);
    return to.origin === from.origin && to.pathname !== from.pathname;
  } catch { return false; }
}

export interface LayoutInfo { kind: Kind; templateId: string; version: number; versionId: string; name: string }
/** The current version of every usable layout, by version id. Used to learn the kind of a message and to start blank. */
export async function loadLayouts(api: Req): Promise<LayoutInfo[]> {
  const m = mailApi(api);
  const list = (await m.templates({ archived: false })).data.filter((t) => t.current_version > 0);
  const out = await Promise.all(list.map(async (t) => {
    try {
      const r = (await m.template(t.id)).data;
      const ok = t.kind === 'marketing' || !!t.approved_by;
      return r.version && ok ? { kind: t.kind, templateId: t.id, version: r.version.version, versionId: r.version.id, name: t.name } : null;
    } catch { return null; }
  }));
  return out.filter((x): x is LayoutInfo => !!x);
}

/** The empty slots of a layout, for a blank email. */
export async function blankWords(api: Req, layout: LayoutInfo): Promise<{ words: Words; names: string[] }> {
  const mjml = (await mailApi(api).templateVersion(layout.templateId, layout.version)).data.mjml ?? '';
  const names = slotNames(mjml);
  return { words: { subject: '', preheader: '', slots: Object.fromEntries(names.map((n) => [n, ''])) }, names };
}

/** What a past email gives a new one: type, From, audience and purpose. Never the test time or the schedule. */
export function fromPast(s: Send): { type: Kind; senderId: string; audience: AudChoice | null; purpose: string } {
  return { type: parseKind(s.type) ?? 'marketing', senderId: s.sender_id, audience: audienceOf(s), purpose: s.purpose ?? '' };
}

/** The blockers that mean the From address is wrong for this email. */
export const senderBlocked = (r: Review | null, problems: Blocker[] = []): boolean =>
  [...(r?.blockers ?? []), ...problems].some((b) => ['SENDER_INACTIVE', 'FROM_NOT_ALLOWED', 'SENDER_TYPE_MISMATCH'].includes(b.code));
