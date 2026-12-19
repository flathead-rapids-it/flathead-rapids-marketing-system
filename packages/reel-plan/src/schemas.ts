// JSON Schemas (draft 2020-12 subset) for the request and the plan. Plain data, so an agent tool
// definition can be generated from them. validate.ts checks values against exactly this subset.

const int = (min: number, max: number) => ({ type: 'integer', minimum: min, maximum: max });
const num = (min: number, max: number) => ({ type: 'number', minimum: min, maximum: max });
const str = (max = 200) => ({ type: 'string', minLength: 1, maxLength: max });
const range = { type: 'array', minItems: 2, maxItems: 2, items: int(0, 36_000_000) };
const ranges = { type: 'array', maxItems: 64, items: range };
const xy = { type: 'object', additionalProperties: false, required: ['x', 'y'], properties: { x: num(0, 1), y: num(0, 1) } };

const beatGrid = {
  type: 'object',
  // Extra fields (wave, energy_per_beat, ...) are allowed: the stored grid carries them.
  additionalProperties: true,
  required: ['bpm', 'beats_ms', 'strength', 'downbeats', 'first_stable_beat_idx', 'analyzed_to_ms', 'sections', 'drops', 'confidence'],
  properties: {
    audio_id: str(32),
    bpm: num(30, 400),
    beats_per_bar: int(2, 8),
    beats_ms: { type: 'array', minItems: 2, maxItems: 400, items: int(0, 36_000_000) },
    strength: { type: 'array', maxItems: 400, items: num(0, 100) },
    downbeats: { type: 'array', maxItems: 400, items: int(0, 399) },
    first_stable_beat_idx: int(0, 399),
    analyzed_to_ms: int(0, 36_000_000),
    sections: {
      type: 'array',
      maxItems: 64,
      items: {
        type: 'object',
        additionalProperties: true,
        required: ['start_ms', 'end_ms', 'energy', 'change_strength'],
        properties: { start_ms: int(0, 36_000_000), end_ms: int(0, 36_000_000), energy: { enum: ['low', 'mid', 'high'] }, change_strength: num(0, 100) },
      },
    },
    drops: {
      type: 'array',
      maxItems: 64,
      items: {
        type: 'object',
        additionalProperties: true,
        required: ['t_ms', 'beat_idx', 'kind', 'strength'],
        properties: { t_ms: int(0, 36_000_000), beat_idx: int(0, 399), kind: { enum: ['drop', 'break', 'build_start'] }, strength: num(0, 100) },
      },
    },
    confidence: {
      type: 'object',
      additionalProperties: true,
      required: ['overall', 'label', 'half_double_risk'],
      properties: { overall: num(0, 1), label: { enum: ['good', 'ok', 'low'] }, half_double_risk: { type: 'boolean' } },
    },
  },
};

export const requestSchema = {
  $id: 'reel-plan-request/1',
  type: 'object',
  additionalProperties: false,
  required: ['schema', 'kind', 'grid', 'style'],
  properties: {
    schema: { const: 'reel-plan-request/1' },
    kind: { enum: ['slideshow', 'video'] },
    grid: beatGrid,
    audio_offset_ms: int(-10_000, 10_000),
    style: { enum: ['calm', 'punchy', 'hype'] },
    snap: { type: 'object', additionalProperties: false, required: ['unit'], properties: { unit: { enum: ['auto', '1_beat', '2_beats', '4_beats', 'bar'] } } },
    length: {
      type: 'object',
      additionalProperties: false,
      properties: { target_ms: int(3000, 90_000), min_ms: int(3000, 90_000), max_ms: int(3000, 90_000) },
    },
    photos: {
      type: 'array',
      maxItems: 12,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id'],
        properties: {
          id: str(),
          role: { enum: ['hero', 'normal'] },
          focus: {
            type: 'object',
            additionalProperties: false,
            required: ['x', 'y', 'w', 'h'],
            properties: { x: num(0, 1), y: num(0, 1), w: num(0, 1), h: num(0, 1), found: { enum: ['faces', 'labels'] } },
          },
        },
      },
    },
    allow_reuse: { type: 'boolean' },
    emphasize_drops: { type: 'boolean' },
    pins: {
      type: 'array',
      maxItems: 12,
      items: { type: 'object', additionalProperties: false, required: ['photo_id', 'min_beats'], properties: { photo_id: str(), min_beats: int(1, 32) } },
    },
    avoid_ranges_ms: ranges,
    video: {
      type: ['object', 'null'],
      additionalProperties: false,
      required: ['duration_ms', 'fps'],
      properties: {
        duration_ms: int(1, 3_600_000),
        fps: num(1, 240),
        moments: {
          type: 'array',
          maxItems: 16,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['src_ms'],
            properties: { src_ms: int(0, 3_600_000), kind: str(40), importance: int(1, 5) },
          },
        },
        avoid_src_ranges_ms: ranges,
        speed: { type: 'object', additionalProperties: false, properties: { min: num(0.1, 1), max: num(1, 4), allow: { type: 'boolean' } } },
      },
    },
  },
};

const message = {
  type: 'object',
  additionalProperties: false,
  required: ['code', 'message', 'clip_index'],
  properties: { code: str(60), message: str(300), clip_index: { type: ['integer', 'null'] } },
};

const framing = {
  type: 'object',
  additionalProperties: false,
  required: ['cx', 'cy', 'zoom'],
  properties: { cx: num(0, 1), cy: num(0, 1), zoom: num(1, 3) },
};

const motion = {
  oneOf: [
    { type: 'object', additionalProperties: false, required: ['type'], properties: { type: { const: 'still' } } },
    {
      type: 'object',
      additionalProperties: false,
      required: ['type', 'from', 'to', 'anchor'],
      properties: { type: { const: 'zoom_in' }, from: num(1, 3), to: num(1, 3), anchor: xy },
    },
    {
      type: 'object',
      additionalProperties: false,
      required: ['type', 'scale', 'from', 'to'],
      properties: { type: { const: 'pan' }, scale: num(1, 3), from: xy, to: xy },
    },
    {
      type: 'object',
      additionalProperties: false,
      required: ['type', 'from', 'to', 'ease'],
      properties: { type: { const: 'frames' }, from: framing, to: framing, ease: { enum: ['linear', 'in', 'out', 'in_out'] } },
    },
  ],
};

export const planSchema = {
  $id: 'reel-plan/1',
  type: 'object',
  additionalProperties: false,
  required: ['schema', 'engine_version', 'plan_id', 'kind', 'fps', 'total_ms', 'total_frames', 'audio', 'clips', 'speed_ramps', 'hits', 'source', 'stats', 'warnings', 'errors'],
  properties: {
    schema: { const: 'reel-plan/1' },
    engine_version: str(20),
    plan_id: str(80),
    kind: { enum: ['slideshow', 'video'] },
    fps: { const: 30 },
    total_ms: int(0, 36_000_000),
    total_frames: int(0, 1_080_000),
    audio: {
      type: 'object',
      additionalProperties: false,
      required: ['audio_id', 'offset_ms'],
      properties: { audio_id: { type: ['string', 'null'] }, offset_ms: int(-10_000, 10_000) },
    },
    clips: {
      type: 'array',
      maxItems: 200,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['index', 'photo_id', 'start_frame', 'end_frame', 'start_ms', 'end_ms', 'start_beat_idx', 'length_beats', 'on_downbeat', 'transition_in', 'motion', 'reasons'],
        properties: {
          index: int(0, 199),
          photo_id: { type: ['string', 'null'] },
          start_frame: int(0, 1_080_000),
          end_frame: int(0, 1_080_000),
          start_ms: int(0, 36_000_000),
          end_ms: int(0, 36_000_000),
          start_beat_idx: int(0, 399),
          length_beats: int(0, 400),
          on_downbeat: { type: 'boolean' },
          transition_in: {
            type: 'object',
            additionalProperties: false,
            required: ['type', 'ms'],
            properties: { type: { enum: ['cut', 'fade'] }, ms: int(0, 2000) },
          },
          motion,
          reasons: { type: 'array', maxItems: 20, items: str(60) },
        },
      },
    },
    speed_ramps: {
      type: 'array',
      maxItems: 64,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'start_ms', 'end_ms', 'start_frame', 'end_frame', 'speed_from', 'speed_to', 'easing'],
        properties: {
          id: str(20),
          start_ms: int(0, 36_000_000),
          end_ms: int(0, 36_000_000),
          start_frame: int(0, 1_080_000),
          end_frame: int(0, 1_080_000),
          speed_from: num(0.05, 8),
          speed_to: num(0.05, 8),
          easing: { enum: ['linear', 'smooth'] },
          hit_beat_idx: int(0, 399),
          reason: str(60),
        },
      },
    },
    hits: {
      type: 'array',
      maxItems: 400,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['t_ms', 'frame', 'type', 'strength', 'beat_idx', 'reason'],
        properties: {
          t_ms: int(0, 36_000_000),
          frame: int(0, 1_080_000),
          type: { enum: ['zoom_pulse', 'flash'] },
          strength: num(0, 1),
          beat_idx: int(0, 399),
          reason: str(60),
        },
      },
    },
    source: {
      type: ['object', 'null'],
      additionalProperties: false,
      required: ['src_start_ms', 'src_end_ms', 'source_used_ms', 'min_speed'],
      properties: { src_start_ms: int(0, 3_600_000), src_end_ms: int(0, 3_600_000), source_used_ms: int(0, 3_600_000), min_speed: num(0.05, 1) },
    },
    stats: {
      type: 'object',
      additionalProperties: false,
      required: ['cuts', 'cuts_on_downbeat', 'max_cut_to_beat_ms', 'min_hold_ms', 'max_hold_ms'],
      properties: {
        cuts: int(0, 400),
        cuts_on_downbeat: int(0, 400),
        max_cut_to_beat_ms: int(0, 36_000_000),
        min_hold_ms: int(0, 36_000_000),
        max_hold_ms: int(0, 36_000_000),
      },
    },
    warnings: { type: 'array', maxItems: 200, items: message },
    errors: { type: 'array', maxItems: 200, items: message },
  },
};

export const checkRequestSchema = {
  $id: 'reel-plan-check-request/1',
  type: 'object',
  additionalProperties: false,
  required: ['request', 'plan'],
  properties: { request: requestSchema, plan: planSchema },
};
