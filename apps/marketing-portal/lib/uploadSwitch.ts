// Words for the "Require verified email for uploads" switch. Pure, so they are tested without a browser.
import type { VerificationSetting } from './api';

export const SWITCH_LABEL = 'Require verified email for uploads';
export const OFF_WARNING = 'Anyone can upload without proving an email';
export const SES_NOTE =
  'While the email sender (Amazon SES) is in sandbox, only SES-verified addresses receive codes. Other uploaders cannot finish if this is on. Check SES before you turn it on.';

export function stateText(s: VerificationSetting): string {
  return s.required ? 'On: uploaders must verify an email with a 6-digit code' : 'Off: anyone can upload without proving an email';
}

/** "Changed by Ada on Dec 7, 10:00 AM", or the default note when nobody has changed it yet. */
export function changedText(s: VerificationSetting, fmt: (iso: string) => string = (iso) => new Date(iso).toLocaleString()): string {
  if (s.source === 'default' || !s.updated_at) return 'Not changed yet. Using the value set when the system was deployed.';
  return `Changed${s.updated_by_name ? ` by ${s.updated_by_name}` : ''} on ${fmt(s.updated_at)}`;
}
