/**
 * Types for the ad spec table. Plain data, no I/O, browser-safe.
 * This package does not import @frys/ads-core and ads-core does not import it:
 * the two meet only through plain strings (a slot id, a spec hash).
 */

/**
 * Where a rule comes from.
 *  V     vendor-stated: read on the vendor's own page (source_url, verified_on).
 *  S     secondary: a snippet or a third party that cites the vendor. Not trusted.
 *  U     unverified: recalled, inferred, or sources disagree.
 *  house our own rule (no vendor page). Never gates a slot's confidence.
 */
export type Tag = 'V' | 'S' | 'U' | 'house';

/** `error` blocks. `warn` is shown but does not block. Error only where a vendor states a hard limit (or a rights/legal rule). */
export type Severity = 'error' | 'warn';

export type Channel = 'meta' | 'google' | 'tiktok' | 'x' | 'amazon';
export type SlotKind = 'video' | 'image' | 'logo' | 'text';

/** Ids of the checks a rule can drive. File checks are implemented by V4, plan checks here. */
export type CheckId =
  // plan checks (this package)
  | 'copy_len'
  | 'copy_required'
  | 'copy_chars'
  | 'copy_lint'
  | 'overlay_in_safe'
  | 'audio_rights'
  | 'minors_age'
  | 'youtube_ready'
  | 'duration'
  | 'spec_fresh'
  // file checks (types only here, implemented by V4)
  | 'ratio'
  | 'size_min'
  | 'size_exact'
  | 'container'
  | 'codec'
  | 'pix_fmt'
  | 'sar'
  | 'cfr'
  | 'fps'
  | 'audio'
  | 'audio_absent'
  | 'bitrate'
  | 'moov_first'
  | 'no_edit_list'
  | 'bytes';

/** Rule values are plain JSON. Shape per check is documented in rules.ts. */
export type RuleValue = number | string | boolean | number[] | string[] | Record<string, unknown>;

export interface Rule {
  /** Unique: `<slotId>#<check>[:<field>]`. */
  id: string;
  check: CheckId;
  severity: Severity;
  tag: Tag;
  value: RuleValue;
  /** The vendor page that states (or was tried for) this rule. null for house rules. */
  source_url: string | null;
  /** Key into SOURCES. 'house' for house rules. */
  source: string;
  /** Date (YYYY-MM-DD) the rule was last read or looked at. */
  verified_on: string;
  /** True when the slot's acceptance depends on this rule. Core rules set the slot's confidence. */
  core: boolean;
  note?: string;
}

/** A box as fractions (0..1) of the frame: x, y is the top-left corner. */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface SafeZone {
  id: string;
  tag: Tag;
  severity: Severity;
  /** Area where text and logos may sit, as fractions of the frame. */
  box: Box;
  source_url: string | null;
  verified_on: string;
  note?: string;
}

export interface SlotSpec {
  id: string;
  channel: Channel;
  placement: string;
  label: string;
  kind: SlotKind;
  /** Aspect ratio, w:h. 0 for text slots. */
  ratio: { w: number; h: number };
  /** Size we render. 0x0 for text slots. */
  size: { w: number; h: number };
  /** Encode profile name for video (profiles live with the generator, not here). */
  profile: 'std30' | 'amazon2997' | null;
  /** Amazon: files are produced, nothing is pushed. */
  export_only?: boolean;
  /** Amazon 9:16: supply is limited to Twitch and Amazon Publisher Direct. */
  limited_supply?: boolean;
  rules: Rule[];
  safe_zones: SafeZone[];
  /** Hash of the rule fields that change what is accepted. Not security. See specHash(). */
  spec_hash: string;
}

/** What the confidence of a slot allows. */
export type SlotConfidence = 'verified' | 'unverified';

export interface Source {
  id: string;
  url: string;
  /** Short name of what it covers. */
  covers: string;
  note?: string;
}
