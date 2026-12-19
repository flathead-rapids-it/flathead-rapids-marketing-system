// Types for reel-plan-request/1 and reel-plan/1 (see .review/reels-beat-design.md sections 3.2 and 3.4).
// All times are integer milliseconds. Grid times are in preview-file time; plan times are in Reel time.

export const ENGINE_VERSION = '1.0.0';
export const FPS = 30;

export type Style = 'calm' | 'punchy' | 'hype';
export type Kind = 'slideshow' | 'video';
export type SnapUnit = 'auto' | '1_beat' | '2_beats' | '4_beats' | 'bar';

/** The parts of a beat-grid/1 object the planner reads. Other fields (wave, ...) are allowed and ignored. */
export interface BeatGrid {
  audio_id?: string;
  bpm: number;
  beats_per_bar?: number;
  beats_ms: number[];
  strength: number[];
  /** Indexes into beats_ms. */
  downbeats: number[];
  first_stable_beat_idx: number;
  analyzed_to_ms: number;
  sections: { start_ms: number; end_ms: number; energy: 'low' | 'mid' | 'high'; change_strength: number }[];
  drops: { t_ms: number; beat_idx: number; kind: 'drop' | 'break' | 'build_start'; strength: number }[];
  confidence: { overall: number; label: 'good' | 'ok' | 'low'; half_double_risk: boolean };
}

/** A box as fractions of the image. */
export interface Focus {
  x: number;
  y: number;
  w: number;
  h: number;
  found?: 'faces' | 'labels';
}

export interface PhotoInput {
  id: string;
  role?: 'hero' | 'normal';
  focus?: Focus;
}

export interface VideoInput {
  duration_ms: number;
  fps: number;
  moments?: { src_ms: number; kind?: string; importance?: number }[];
  avoid_src_ranges_ms?: [number, number][];
  speed?: { min?: number; max?: number; allow?: boolean };
}

export interface PlanRequest {
  schema: 'reel-plan-request/1';
  kind: Kind;
  grid: BeatGrid;
  audio_offset_ms?: number;
  style: Style;
  snap?: { unit: SnapUnit };
  length?: { target_ms?: number; min_ms?: number; max_ms?: number };
  photos?: PhotoInput[];
  allow_reuse?: boolean;
  emphasize_drops?: boolean;
  pins?: { photo_id: string; min_beats: number }[];
  avoid_ranges_ms?: [number, number][];
  video?: VideoInput | null;
}

export type Motion =
  | { type: 'still' }
  | { type: 'zoom_in'; from: number; to: number; anchor: { x: number; y: number } }
  | { type: 'pan'; scale: number; from: { x: number; y: number }; to: { x: number; y: number } }
  | { type: 'frames'; from: Framing; to: Framing; ease: Ease };

/** One framing of a photo: the window centre (0 to 1 of the photo) and the zoom (1 or more). */
export interface Framing {
  cx: number;
  cy: number;
  zoom: number;
}

export type Ease = 'linear' | 'in' | 'out' | 'in_out';

export interface Transition {
  type: 'cut' | 'fade';
  ms: number;
}

export interface Clip {
  index: number;
  /** Photo id for a slideshow, null for the source clip of a video Reel. */
  photo_id: string | null;
  start_frame: number;
  end_frame: number;
  start_ms: number;
  end_ms: number;
  start_beat_idx: number;
  length_beats: number;
  on_downbeat: boolean;
  transition_in: Transition;
  motion: Motion;
  reasons: string[];
}

export interface SpeedRamp {
  id: string;
  start_ms: number;
  end_ms: number;
  start_frame: number;
  end_frame: number;
  speed_from: number;
  speed_to: number;
  easing: 'linear' | 'smooth';
  hit_beat_idx?: number;
  reason?: string;
}

export interface Hit {
  t_ms: number;
  frame: number;
  type: 'zoom_pulse' | 'flash';
  /** zoom_pulse: 0 to 1 share of the style's pulse size. flash: brightness change, at most 0.25. */
  strength: number;
  beat_idx: number;
  reason: string;
}

export interface Message {
  code: string;
  message: string;
  clip_index: number | null;
}

export interface Stats {
  cuts: number;
  cuts_on_downbeat: number;
  max_cut_to_beat_ms: number;
  min_hold_ms: number;
  max_hold_ms: number;
}

export interface Plan {
  schema: 'reel-plan/1';
  engine_version: string;
  plan_id: string;
  kind: Kind;
  fps: number;
  total_ms: number;
  total_frames: number;
  audio: { audio_id: string | null; offset_ms: number };
  clips: Clip[];
  speed_ramps: SpeedRamp[];
  hits: Hit[];
  source: { src_start_ms: number; src_end_ms: number; source_used_ms: number; min_speed: number } | null;
  stats: Stats;
  warnings: Message[];
  errors: Message[];
}
