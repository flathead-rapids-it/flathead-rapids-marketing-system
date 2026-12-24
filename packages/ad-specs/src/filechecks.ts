import type { CheckId, Rule, Severity, SlotSpec } from './types.js';
import type { CheckResult } from './validate.js';

/**
 * File checks: TYPES ONLY. Implemented by V4 (reads a rendered file: ffmpeg -i text, a box walker
 * over `moov`, S3 head). Nothing here touches a file, so the package stays browser-safe.
 * Severity, limits and tags come from the slot's rules: V4 must not hard-code them.
 */

/** Ids of the checks V4 implements. */
export const FILE_CHECK_IDS = [
  'ratio',
  'size_min',
  'size_exact',
  'container',
  'codec',
  'pix_fmt',
  'sar',
  'cfr',
  'fps',
  'audio',
  'audio_absent',
  'bitrate',
  'moov_first',
  'no_edit_list',
  'bytes',
  'duration',
] as const satisfies readonly CheckId[];

export type FileCheckId = (typeof FILE_CHECK_IDS)[number];

/** What V4 measures from one file. Fields it could not measure are left out. */
export interface FileInfo {
  container?: string;
  width?: number;
  height?: number;
  bytes?: number;
  durationMs?: number;
  videoCodec?: string;
  pixFmt?: string;
  /** "1:1" */
  sar?: string;
  fps?: number;
  /** True when frame times are constant (frame count agrees with fps and duration). */
  constantFps?: boolean;
  videoKbps?: number;
  totalKbps?: number;
  hasAudio?: boolean;
  audioCodec?: string;
  audioKbps?: number;
  audioSampleRateHz?: number;
  audioChannels?: number;
  moovFirst?: boolean;
  /** True when moov/trak/edts/elst exists. */
  hasEditList?: boolean;
}

export interface FileCheckInput {
  slot: SlotSpec;
  info: FileInfo;
  /** From the master. Rules with `when: audio_policy=none` apply only when this is 'none'. */
  audio_policy?: string;
}

/** The rules V4 must evaluate for a slot, with severity already decided by the table. */
export function requiredFileChecks(slot: SlotSpec): Rule[] {
  const ids: ReadonlySet<string> = new Set(FILE_CHECK_IDS);
  return slot.rules.filter((r) => ids.has(r.check));
}

/**
 * False when a rule is conditional on video length and the file is shorter (value.fromMs, e.g. Meta Reels
 * minimum width 500 px from 30 s). An unknown length applies the rule (stricter). File checkers call this per rule.
 */
export function ruleApplies(rule: Rule, info: { durationMs?: number }): boolean {
  const from = (rule.value as { fromMs?: unknown } | null)?.fromMs;
  if (typeof from !== 'number') return true;
  return info.durationMs === undefined || info.durationMs >= from;
}

/** V4 implements this. Same result shape as planChecks, so one status function covers both. */
export type FileChecker = (input: FileCheckInput) => CheckResult[];

export type { CheckResult, Severity };
