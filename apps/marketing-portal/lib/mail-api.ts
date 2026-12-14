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
