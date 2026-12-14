// The Mail area, part 2 (mail module M10): types, the API calls to /mail/v1 and the plain words for templates, messages,
// suppressions and settings. Pure helpers live here so they test in node. The screens are in components/mail/.
// There is no call here that changes the sending mode. The API has none, and the portal must never add one (a test checks).

import type { Api } from './api';
import { qs } from './people-api';

const P = '/mail/v1';
const enc = encodeURIComponent;

export type Kind = 'marketing' | 'guaranteed';
export interface Issue { code: string; message: string }
export interface Lint { ok: boolean; errors: Issue[]; warnings: Issue[]; html_bytes: number }
export interface Starter { key: string; name: string; kind: Kind; description?: string }
export interface Template {
  id: string; name: string; kind: Kind; starter_key: string | null; archived: boolean; current_version: number;
  created_at: string; updated_at: string; approved_by: string | null; approved_at: string | null; lint: Lint | null;
}
export interface TemplateVersion {
  id: string; template_id: string; version: number; mjml?: string; text_override?: string | null; note: string | null; lint: Lint | null;
  approved_by: string | null; approved_at: string | null; created_by: string | null; created_at: string;
}
export interface Content { id: string; name: string; archived: boolean; current_version: number; created_by: string | null; created_at: string; updated_at: string }
export interface ContentBody { slots?: Record<string, string>; images?: unknown[] }
export interface ContentVersion {
  id: string; content_id: string; version: number; subject: string; preheader: string; body: ContentBody; email_template_version_id: string;
  lint: Lint | null; created_by: string | null; created_at: string;
}
export interface Preview { html: string; text: string; subject: string; preheader: string; bytes: number; lint: Lint }
export interface Sender {
  id: string; kind: Kind; channel: string; sender_ref: string; from_address: string; display_name: string; reply_to: string | null; active: boolean;
}
export interface SuppressionPerson { id: string; first_name: string; last_name: string }
export interface Suppression {
  id: string; channel: string; address_norm: string; address: string | null; contact_point_id: string | null; scope: 'marketing' | 'all';
  source: 'link' | 'one_click' | 'staff' | 'bounce' | 'complaint'; reason_code: string | null; reason_text: string | null; send_id: string | null;
  set_by: string | null; created_at: string; updated_at: string; people: SuppressionPerson[];
}
export interface ContactEvent { id: string; event: string; scope: string | null; source: string | null; reason_code: string | null; send_id: string | null; person_id: string | null; actor: string | null; created_at: string }
export interface SettingRow { key: string; value: string; default: string; is_default: boolean; updated_by: string | null; updated_at: string | null }
export interface KillState { paused: boolean; reason: string | null; set_by: string | null; updated_at: string | null }
export interface SendControl { mode: string; mode_note: string | null; kill_switch: KillState }

export type SendStatus = 'draft' | 'scheduled' | 'queued' | 'sending' | 'paused' | 'sent' | 'canceled' | 'failed';
export interface Send {
  id: string; name: string; type: Kind; status: SendStatus; purpose: string | null; sender_id: string; content_version_id: string; subject: string; preheader: string;
  audience: { deliver_to: string; rule: Record<string, unknown>; source?: { group_id?: string; segment_id?: string } }; channels: string[]; recipient_count: number | null;
  frozen_at: string | null; scheduled_at: string | null; started_at: string | null; finished_at: string | null; test_sent_at: string | null; pause_reason: string | null; error: string | null;
  created_by: string | null; created_at: string; updated_at: string;
}
export interface SendCounts { by_status?: Record<string, number>; skipped_by_reason?: Record<string, number> }
export interface Blocker { code: string; message: string; status?: number }
export interface Capped<T> { items: T[]; total: number; truncated: boolean }
export interface Review {
  send: { id: string; name: string; type: Kind; status: SendStatus; purpose: string | null; subject: string; preheader: string; frozen_at: string | null; test_sent_at: string | null };
  sender: { from_address: string; display_name: string; reply_to: string | null } | null; mode: string; kill_switch: KillState; frozen: boolean; as_of?: string;
  counts: { subjects?: number; addresses_to_mail: number; addresses_skipped?: number; skipped_by_reason?: Record<string, number>; players_reached?: number; no_reachable_address?: number; only_suppressed?: number; by_status?: Record<string, number> };
  allowlist?: { enabled: boolean; would_send: number; of: number }; daily_cap?: { cap: number; used: number };
  skipped?: Capped<{ address: string; reason: string }>; warnings?: { code: string; message: string }[]; empty?: boolean;
  samples?: { to: string; from: string; reply_to: string | null; subject: string; html: string; text: string }[]; blockers: Blocker[];
}
export interface AudiencePreview {
  counts: Record<string, number | Record<string, number>>; empty: boolean; warnings: ({ code?: string; message?: string } | string)[]; suppression_checked: boolean; as_of: string;
  sample?: { address: string; first_name: string | null; player_first_names: string[] }[];
}
export interface RecipientRow { id: string; address: string; status: string; skip_reason: string | null; first_name: string | null; sent_at: string | null; error: string | null }
export interface ReportRow {
  id: string; name: string; type: Kind; status: SendStatus; pause_reason: string | null; scheduled_at: string | null; started_at: string | null; finished_at: string | null; recipient_count: number | null;
  mailed: number; delivered: number; bounced: number; complained: number; delivered_rate: number | null; bounce_rate: number | null; complaint_rate: number | null;
}
export interface Report {
  send: { id: string; name: string; type: Kind; status: SendStatus; subject: string; pause_reason?: string | null };
  headline: { to_mail: number; mailed: number; delivered: number; bounced: number; complained: number; delivered_rate: number | null; bounce_rate: number | null; complaint_rate: number | null };
  other: { accepted_no_result_yet: number; pending: number; sending: number; failed: number; unknown: number; dry: number; skipped: number; skipped_by_reason: Record<string, number> };
  bounces: { permanent: number; soft_events: number; kinds: { bounce_type: string | null; sub_type: string | null; n: number }[] };
  complaints: { total: number; kinds: { feedback_type: string | null; n: number }[] };
  engagement: { opens_estimated: { recipients: number; events: number }; clicks_estimated: { recipients: number; events: number; top_links: { link: string; clicks: number }[] }; note: string };
  delays: number;
}

type List<T> = { data: T[]; limit?: number; offset?: number; total?: number };

export function mailApi(api: Pick<Api, 'request'>) {
  const r = api.request;
  return {
    starters: () => r<List<Starter>>('GET', `${P}/template-starters`),
    templates: (f: { kind?: Kind | null; archived?: boolean } = {}) => r<List<Template>>('GET', `${P}/templates${qs({ kind: f.kind, archived: f.archived ? 'true' : undefined, limit: 200 })}`),
    template: (id: string) => r<{ data: { template: Template; version: TemplateVersion | null } }>('GET', `${P}/templates/${enc(id)}`),
    createTemplate: (b: { name: string; starter_key: string }) => r<{ data: unknown }>('POST', `${P}/templates`, b),
    archiveTemplate: (id: string, archived: boolean) => r<{ data: unknown }>('PATCH', `${P}/templates/${enc(id)}`, { archived }),
    templateVersions: (id: string) => r<List<TemplateVersion>>('GET', `${P}/templates/${enc(id)}/versions`),
    templateVersion: (id: string, n: number) => r<{ data: TemplateVersion }>('GET', `${P}/templates/${enc(id)}/versions/${n}`),
    saveTemplateVersion: (id: string, b: { mjml: string; note?: string }) => r<{ data: TemplateVersion }>('POST', `${P}/templates/${enc(id)}/versions`, b),
    approveVersion: (id: string, n: number) => r<{ data: TemplateVersion }>('POST', `${P}/templates/${enc(id)}/versions/${n}/approve`, {}),
    preview: (b: object) => r<{ data: Preview }>('POST', `${P}/templates/preview`, b),
    contents: (archived = false) => r<List<Content>>('GET', `${P}/contents${qs({ archived: archived ? 'true' : undefined, limit: 200 })}`),
    content: (id: string) => r<{ data: { content: Content; version: ContentVersion | null } }>('GET', `${P}/contents/${enc(id)}`),
    createContent: (name: string) => r<{ data: Content }>('POST', `${P}/contents`, { name }),
    archiveContent: (id: string, archived: boolean) => r<{ data: Content }>('PATCH', `${P}/contents/${enc(id)}`, { archived }),
    saveContentVersion: (id: string, b: object) => r<{ data: ContentVersion }>('POST', `${P}/contents/${enc(id)}/versions`, b),
    senders: () => r<List<Sender>>('GET', `${P}/senders`),

    sends: (f: { status?: string | null; page?: number } = {}) => r<List<Send>>('GET', `${P}/sends${qs({ status: f.status, limit: SEND_PAGE, offset: Math.max(0, f.page ?? 0) * SEND_PAGE })}`),
    send: (id: string) => r<{ data: Send & SendCounts }>('GET', `${P}/sends/${enc(id)}`),
    createSend: (b: object) => r<{ data: Send; problems: Blocker[] }>('POST', `${P}/sends`, b),
    review: (id: string) => r<{ data: Review }>('GET', `${P}/sends/${enc(id)}/review`),
    testSend: (id: string) => r<{ data: { results: { to: string; outcome: string; reason?: string; error?: string }[]; test_recorded: boolean } }>('POST', `${P}/sends/${enc(id)}/test`, {}),
    startSend: (id: string, expected_count: number) => r<{ data: Send & SendCounts }>('POST', `${P}/sends/${enc(id)}/start`, { expected_count }),
    scheduleSend: (id: string, b: { scheduled_at: string; expected_count: number }) => r<{ data: Send & { club_time: string; zone: string }; warnings: { code: string; message: string }[]; note: string }>('POST', `${P}/sends/${enc(id)}/schedule`, b),
    unscheduleSend: (id: string) => r<{ data: Send }>('POST', `${P}/sends/${enc(id)}/unschedule`, {}),
    pauseSend: (id: string) => r<{ data: Send }>('POST', `${P}/sends/${enc(id)}/pause`, { reason: 'paused from the portal' }),
    resumeSend: (id: string) => r<{ data: Send }>('POST', `${P}/sends/${enc(id)}/resume`, {}),
    cancelSend: (id: string) => r<{ data: Send }>('POST', `${P}/sends/${enc(id)}/cancel`, {}),
    recipients: (id: string, status?: string | null) => r<List<RecipientRow>>('GET', `${P}/sends/${enc(id)}/recipients${qs({ status, limit: 100 })}`),
    report: (id: string) => r<{ data: Report }>('GET', `${P}/sends/${enc(id)}/report`),
    reportSends: () => r<List<ReportRow>>('GET', `${P}/reports/sends${qs({ limit: 50 })}`),
    audiencePreview: (b: object) => r<{ data: AudiencePreview }>('POST', `${P}/audience/preview`, b),
    groups: () => r<List<{ id: string; name: string; deliver_to: string; member_count?: number }>>('GET', `${P}/groups`),
    segments: () => r<List<{ id: string; name: string; deliver_to: string }>>('GET', `${P}/segments`),

    suppressions: (f: { q?: string | null; scope?: string | null; source?: string | null; page?: number }) =>
      r<List<Suppression>>('GET', `${P}/suppressions${qs({ q: f.q?.trim(), scope: f.scope, source: f.source, limit: SUPPRESSION_PAGE, offset: Math.max(0, f.page ?? 0) * SUPPRESSION_PAGE })}`),
    suppression: (id: string) => r<{ data: Suppression & { events: ContactEvent[] } }>('GET', `${P}/suppressions/${enc(id)}`),
    addSuppression: (b: { address: string; scope: 'marketing' | 'all'; reason_code?: string; reason_text?: string }) => r<{ data: Suppression; created: boolean }>('POST', `${P}/suppressions`, b),
    removeSuppression: (id: string) => r<unknown>('DELETE', `${P}/suppressions/${enc(id)}`),

    settings: () => r<{ data: SettingRow[] }>('GET', `${P}/settings`),
    saveSettings: (b: Record<string, string>) => r<{ data: string[] }>('PATCH', `${P}/settings`, b),
    sendControl: () => r<{ data: SendControl }>('GET', `${P}/send-control`),
    pauseAll: (reason: string) => r<{ data: { kill_switch: KillState } }>('POST', `${P}/send-control/pause`, { reason }),
    resumeAll: (reason: string) => r<{ data: { kill_switch: KillState } }>('POST', `${P}/send-control/resume`, { reason }),
  };
}
export type MailApi = ReturnType<typeof mailApi>;

// ---- Plain words ----

export const KIND_LABEL: Record<Kind, string> = { marketing: 'News and updates', guaranteed: 'Service message' };
export const KIND_MEANS: Record<Kind, string> = {
  marketing: 'Has an unsubscribe link. People who opted out do not get it.',
  guaranteed: 'No unsubscribe link. Goes to everyone in the audience except bounced or spam-reported addresses. An admin must approve the layout.',
};

/** Layout is waiting for an admin: a service message layout nobody approved. */
export const needsApproval = (t: Pick<Template, 'kind' | 'approved_by'>): boolean => t.kind === 'guaranteed' && !t.approved_by;

// ---- Messages: slots become form fields ----

/** The slot names a layout asks for, in order, like the service does (`{{slot:x}}` and `{{slot_p:x}}`). */
export function slotNames(mjml: string): string[] {
  return [...new Set([...mjml.matchAll(/\{\{slot(?:_p)?:([a-z_]+)\}\}/g)].map((m) => m[1]))].filter((n) => n !== 'subject' && n !== 'preheader');
}

export interface SlotField { name: string; label: string; multiline: boolean; type: 'text' | 'url' }
const MULTI = new Set(['body', 'intro', 'signoff', 'change_summary']);
export function slotField(name: string): SlotField {
  const label = name.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
  return { name, label, multiline: MULTI.has(name), type: name.endsWith('_url') ? 'url' : 'text' };
}

/** What to send to the preview or save call: every slot, empty ones too, so the saved version lists them all. */
export function contentBody(f: { subject: string; preheader: string; slots: Record<string, string>; names: string[] }) {
  const slots: Record<string, string> = {};
  for (const n of f.names) slots[n] = f.slots[n] ?? '';
  return { subject: f.subject, preheader: f.preheader, slots };
}

/** Slot names to show for a message: the chosen layout's, else the ones its saved version used. */
export function namesFor(layoutMjml: string | null, saved: ContentVersion | null): string[] {
  if (layoutMjml) return slotNames(layoutMjml);
  return Object.keys(saved?.body?.slots ?? {});
}

export const lintLine = (i: Issue) => i.message;
export const lintSummary = (l: Lint | null | undefined): string =>
  !l ? 'Not checked yet' : l.ok ? (l.warnings.length ? `Ready, with ${l.warnings.length} ${l.warnings.length === 1 ? 'tip' : 'tips'}` : 'Ready') : `${l.errors.length} ${l.errors.length === 1 ? 'problem' : 'problems'} to fix`;

export const PREVIEW_WIDTH = { phone: 390, desktop: 640 } as const;
export type PreviewSize = keyof typeof PREVIEW_WIDTH;
export const parseSize = (v: string | null): PreviewSize => (v === 'desktop' ? 'desktop' : 'phone');

// ---- Suppressions ----

export const SUPPRESSION_PAGE = 50;
export const SCOPES = ['all', 'marketing'] as const;
export const SOURCES = ['link', 'one_click', 'staff', 'bounce', 'complaint'] as const;
export const SCOPE_LABEL: Record<string, string> = { marketing: 'News and updates only', all: 'All mail' };
export const SOURCE_LABEL: Record<string, string> = { link: 'Unsubscribe page', one_click: 'Mail app unsubscribe button', staff: 'Added by staff', bounce: 'Bounced', complaint: 'Marked as spam' };
export const REASON_LABEL: Record<string, string> = {
  too_many: 'Too many emails', not_relevant: 'Not relevant to me', child_left: 'My child left the club', never_signed_up: 'I never signed up',
  other: 'Other', prefer_not_to_say: 'Prefers not to say', not_asked: 'Not asked (mail app button)',
};
export const reasonText = (code: string | null, text: string | null): string => (code ? `${REASON_LABEL[code] ?? code}${text ? `: ${text}` : ''}` : text ?? 'No reason given');
/** Only these can be lifted by an admin. A bounce or a spam report stays: the address does not work or the person objected. */
export const canLift = (s: Pick<Suppression, 'source'>): boolean => s.source === 'link' || s.source === 'one_click' || s.source === 'staff';
export const parseScope = (v: string | null) => ((SCOPES as readonly string[]).includes(v ?? '') ? v : null);
export const parseSource = (v: string | null) => ((SOURCES as readonly string[]).includes(v ?? '') ? v : null);
export const EVENT_LABEL: Record<string, string> = { opt_out: 'Opted out', staff_added: 'Added by staff', staff_removed: 'Lifted by an admin', opt_in: 'Opt-out undone', bounce: 'Bounced', complaint: 'Marked as spam' };
export const eventText = (e: string) => EVENT_LABEL[e] ?? e.replace(/_/g, ' ');

// ---- Settings ----

export const SETTING_LABEL: Record<string, { label: string; help: string; editable: boolean }> = {
  postal_address: { label: 'Club postal address', help: 'Printed at the bottom of news and updates. The law asks for a real mailing address.', editable: true },
  timezone: { label: 'Time zone', help: 'Scheduled sends use this clock. Example: America/Denver.', editable: true },
  send_rate_per_sec: { label: 'Mails per second', help: 'How fast one send goes out. Changed in the service, not here.', editable: false },
  daily_cap: { label: 'Daily limit', help: 'Most mails the club sends in one day, counted across all sends. Changed in the service, not here.', editable: false },
};
export const SETTING_ORDER = ['postal_address', 'timezone', 'send_rate_per_sec', 'daily_cap'];
export const orderSettings = (rows: SettingRow[]): SettingRow[] =>
  [...rows].filter((r) => r.key in SETTING_LABEL).sort((a, b) => SETTING_ORDER.indexOf(a.key) - SETTING_ORDER.indexOf(b.key));

export const MODE_LABEL: Record<string, string> = { off: 'Off', dryrun: 'Practice (nothing leaves)', allowlist: 'Test addresses only', live: 'Live' };
/** The plain warning when mail could leave the system. Null while the mode is off. The mode is read only here. */
export function modeWarning(mode: string): string | null {
  if (mode === 'off') return null;
  if (mode === 'dryrun') return 'Sending is in practice mode. Messages go through every check but nothing is sent.';
  if (mode === 'allowlist') return 'Sending is limited to test addresses. Real families will not get mail yet.';
  return 'Sending is LIVE. A started send mails real people.';
}
export const MODE_HELP = 'The sending mode is set by the person who runs the system, not in this portal. This page only shows it.';
export const KILL_HELP = 'The kill switch stops every send before its next message. Anyone on the team can switch it on. Only an admin can switch it off.';
export const KILL_CONFIRM_ON = 'Stop all sending now? Sends that are running stop before their next message.';
export const KILL_CONFIRM_OFF = 'Allow sending again? Paused sends do not restart by themselves.';

// ---- Sends ----

export const SEND_PAGE = 50;
export const SEND_STATUS_LABEL: Record<SendStatus, string> = { draft: 'Draft', scheduled: 'Scheduled', queued: 'Starting', sending: 'Sending', paused: 'Paused', sent: 'Done', canceled: 'Canceled', failed: 'Failed' };
export const SEND_STATUS_TONE: Record<SendStatus, 'ok' | 'warn' | 'bad' | 'plain'> = { draft: 'plain', scheduled: 'warn', queued: 'warn', sending: 'warn', paused: 'warn', sent: 'ok', canceled: 'plain', failed: 'bad' };
export const SEND_STATUSES = Object.keys(SEND_STATUS_LABEL) as SendStatus[];
export const parseSendStatus = (v: string | null): SendStatus | null => ((SEND_STATUSES as string[]).includes(v ?? '') ? (v as SendStatus) : null);
/** A send that is still moving. The page reloads itself while it is. */
export const isLive = (s: SendStatus) => s === 'queued' || s === 'sending';
export const canPause = (s: SendStatus) => s === 'queued' || s === 'sending';
export const canCancel = (s: SendStatus) => ['draft', 'scheduled', 'queued', 'sending', 'paused'].includes(s);

export const SKIP_REASON_LABEL: Record<string, string> = {
  invalid_address: 'Not a working address', bounced: 'Bounced before', complained: 'Marked mail as spam before', blocked_all: 'Blocked for all mail', unsubscribed: 'Unsubscribed',
  blocked_marketing: 'Blocked for news and updates', not_allowlisted: 'Not a test address', canceled: 'Send was canceled', duplicate: 'Same address as someone else in the audience',
};
export const skipReasonText = (r: string) => SKIP_REASON_LABEL[r] ?? r.replace(/_/g, ' ');
export const RECIPIENT_STATUS_LABEL: Record<string, string> = { pending: 'Waiting', sending: 'Sending', sent: 'Handed to the mail system', delivered: 'Delivered', bounced: 'Bounced', complained: 'Marked as spam', skipped: 'Skipped', failed: 'Failed', unknown: 'Unknown', dry: 'Practice only' };

/** What stops a send, in plain words. Unknown codes show the service's own text. */
export const BLOCKER_TEXT: Record<string, string> = {
  SEND_MODE_OFF: 'Sending is switched off. Nothing can be mailed until the person who runs the system switches it on.',
  KILL_SWITCH_ON: 'The kill switch is on. An admin must switch it off first.',
  TEST_SEND_REQUIRED: 'Send yourself a test of this exact message first.',
  EMPTY_AUDIENCE: 'Nobody would get this mail. Check the audience.',
  CONTENT_LINT_ERRORS: 'The message has problems to fix. Open it, fix them and make a new send.',
  DAILY_CAP_EXCEEDED: 'This would go over the daily limit.',
  PUBLIC_BASE_URL_MISSING: 'The unsubscribe link is not set up yet, so news and updates cannot start.',
  TOKEN_KEY_MISSING: 'The unsubscribe link cannot be signed yet.',
  SENDER_INACTIVE: 'The From address is switched off.',
  CONFIG_SET_MISSING: 'Mail tracking is not set up for this kind of mail yet.',
  FROM_NOT_ALLOWED: 'The From address is not allowed to send yet.',
  SUPPRESSION_NOT_CHECKED: 'Opt-outs could not be checked, so nothing will be sent.',
};
export const blockerText = (b: Blocker): string => (BLOCKER_TEXT[b.code] && b.code !== 'DAILY_CAP_EXCEEDED' ? BLOCKER_TEXT[b.code] : b.message);
/** Scheduling may go ahead while sending is off or stopped: the send waits. These two are warnings there, not walls. */
export const WAITS_ONLY = ['SEND_MODE_OFF', 'KILL_SWITCH_ON'];
export const canScheduleNow = (bl: Blocker[]) => bl.every((b) => WAITS_ONLY.includes(b.code));
export const canStartNow = (bl: Blocker[]) => bl.length === 0;

/** The big button repeats who it goes to: "Send to 412 people" (an address can be shared, so it counts addresses). */
export const sendButtonText = (n: number, type: Kind) => `${type === 'guaranteed' ? 'Send service message' : 'Send news'} to ${n} ${n === 1 ? 'address' : 'addresses'}`;
export const startConfirmText = (n: number, type: Kind, name: string) =>
  `Send "${name}" to ${n} ${n === 1 ? 'address' : 'addresses'} as ${type === 'guaranteed' ? 'a service message (no unsubscribe link)' : 'news and updates (with an unsubscribe link)'}? Mail already sent cannot be taken back.`;
export const CANCEL_TEXT = 'Cancel this send? Mail already sent cannot be taken back. Nothing more will go out.';

/** The datetime-local box gives "2026-12-20T09:30", which the service reads as club time. */
export const looksLikeClubTime = (v: string) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(v);

/** The scheduled send that starts first, or null. */
export const nextScheduled = (rows: Pick<Send, 'status' | 'scheduled_at' | 'id' | 'name'>[]): { id: string; name: string; scheduled_at: string } | null => {
  const s = rows.filter((r) => r.status === 'scheduled' && r.scheduled_at).sort((a, b) => String(a.scheduled_at).localeCompare(String(b.scheduled_at)));
  return s[0] ? { id: s[0].id, name: s[0].name, scheduled_at: s[0].scheduled_at as string } : null;
};

export const pct = (x: number | null | undefined): string => (x === null || x === undefined ? 'n/a' : `${(x * 100).toFixed(1)}%`);

// ---- Wizard: the choices live in the address ----

export const WIZARD_STEPS = ['type', 'message', 'audience', 'name'] as const;
export type WizardStep = (typeof WIZARD_STEPS)[number];
export const WIZARD_LABEL: Record<WizardStep, string> = { type: 'Kind of mail', message: 'Message and sender', audience: 'Who gets it', name: 'Name and save' };
export const parseStep = (v: string | null): WizardStep => ((WIZARD_STEPS as readonly string[]).includes(v ?? '') ? (v as WizardStep) : 'type');
export const parseKind = (v: string | null): Kind | null => (v === 'marketing' || v === 'guaranteed' ? v : null);
export type AudChoice = { kind: 'group' | 'segment'; id: string };
export const parseAud = (v: string | null): AudChoice | null => {
  const m = /^(group|segment):([0-9a-f-]{36})$/i.exec(v ?? '');
  return m ? { kind: m[1] as 'group' | 'segment', id: m[2] } : null;
};
export const audText = (a: AudChoice) => `${a.kind}:${a.id}`;
/** The first step that still lacks a choice. A person who opens a later step by hand is sent back to it. */
export function firstMissing(c: { type: Kind | null; content: string | null; sender: string | null; aud: AudChoice | null }): WizardStep {
  if (!c.type) return 'type';
  if (!c.content || !c.sender) return 'message';
  if (!c.aud) return 'audience';
  return 'name';
}
export const stepIndex = (s: WizardStep) => WIZARD_STEPS.indexOf(s);
export const GUARANTEED_RULE = 'A service message skips opt-outs, so it needs a typed reason and a layout that an admin approved. A bounced or spam-reported address still never gets it.';
export const DEDUPE_TEXT = 'Each email address gets one mail, even when two parents or a parent and a player share it. The count is addresses, not people.';
export const countOf = (c: Record<string, unknown> | undefined, k: string): number => (c && typeof c[k] === 'number' ? (c[k] as number) : 0);
export const sendHref = (id: string) => `/mail/sends/view/?id=${encodeURIComponent(id)}`;
export const reportHref = (id: string) => `/mail/reports/view/?id=${encodeURIComponent(id)}`;
