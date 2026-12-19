// Server check for Reel overlays (design 3.4 item 4). The list comes from the browser, so every field is checked here.
// Pure: no I/O. The logo lookup in the Library is `checkLogosActive`, which takes the query as an argument.
import { FRAME_NAMES, isDrawableText, MAX_OVERLAYS, MAX_OVERLAY_TEXT, OVERLAY_KINDS, OVERLAY_MOTIONS, STAMP_NAMES, TEXT_COLORS, TEXT_FONTS, type Overlay } from '@frys/reel-plan';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CONTROL = /[\u0000-\u001f\u007f]/;

export type OverlaysChecked = { ok: true; value: Overlay[] } | { ok: false; message: string };
const no = (message: string): OverlaysChecked => ({ ok: false, message });

const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const frac = (v: unknown): v is number => num(v) && v >= 0 && v <= 1;
const oneOf = (list: readonly string[], v: unknown) => typeof v === 'string' && list.includes(v);

/** `durationMs` is the length of the finished Reel. Returns a clean copy with only the known fields. */
export function checkOverlays(raw: unknown, durationMs: number): OverlaysChecked {
  if (raw === undefined || raw === null) return { ok: true, value: [] };
  if (!Array.isArray(raw)) return no('overlays must be a list');
  if (raw.length > MAX_OVERLAYS) return no(`A Reel can have at most ${MAX_OVERLAYS} overlays`);
  const out: Overlay[] = [];
  const ids = new Set<string>();
  for (let i = 0; i < raw.length; i++) {
    const o = raw[i];
    const at = `Overlay ${i + 1}`;
    if (!isObj(o)) return no(`${at} is not an object`);
    if (typeof o.id !== 'string' || !UUID.test(o.id)) return no(`${at} needs an id`);
    if (ids.has(o.id.toLowerCase())) return no(`${at} repeats an id`);
    ids.add(o.id.toLowerCase());
    if (!oneOf(OVERLAY_KINDS, o.kind)) return no(`${at} has an unknown type`);
    const frame = o.kind === 'frame'; // a frame always covers the whole picture: position, width and turn are not read
    if (!frame && (!frac(o.x) || !frac(o.y))) return no(`${at} must sit inside the picture (x and y from 0 to 1)`);
    if (!frame && (!frac(o.width) || o.width <= 0)) return no(`${at} needs a width above 0 and up to 1`);
    if (!frame && (!num(o.rotation) || o.rotation < -180 || o.rotation > 180)) return no(`${at} rotation must be -180 to 180 degrees`);
    if (!Number.isInteger(o.start_ms) || !Number.isInteger(o.end_ms) || o.start_ms < 0) return no(`${at} needs whole-millisecond start and end times`);
    if (o.end_ms <= o.start_ms) return no(`${at} must end after it starts`);
    if (o.end_ms > durationMs) return no(`${at} ends after the Reel ends`);
    if (!Number.isInteger(o.fade_ms) || o.fade_ms < 0 || o.fade_ms * 2 > o.end_ms - o.start_ms) return no(`${at} fade must be 0 or more and at most half its length`);
    if (o.motion !== undefined && !oneOf(OVERLAY_MOTIONS, o.motion)) return no(`${at} has an unknown motion`);
    const v: Overlay = { id: o.id, kind: o.kind, x: frame ? 0.5 : o.x, y: frame ? 0.5 : o.y, width: frame ? 1 : o.width, rotation: frame ? 0 : o.rotation, start_ms: o.start_ms, end_ms: o.end_ms, fade_ms: o.fade_ms };
    if (o.motion !== undefined && !frame) v.motion = o.motion;
    if (o.kind === 'stamp' || o.kind === 'frame') {
      if (!oneOf(o.kind === 'stamp' ? STAMP_NAMES : FRAME_NAMES, o.name)) return no(`${at} uses a ${o.kind} that is not on the list`);
      v.name = o.name;
    } else if (o.kind === 'text') {
      if (typeof o.text !== 'string' || !o.text.trim()) return no(`${at} needs some text`);
      if ([...o.text].length > MAX_OVERLAY_TEXT) return no(`${at} text can have at most ${MAX_OVERLAY_TEXT} characters`);
      if (CONTROL.test(o.text) || !isDrawableText(o.text)) return no(`${at} text has a character that cannot be drawn. Use letters, numbers and common punctuation`);
      const s = o.style;
      if (!isObj(s) || !oneOf(TEXT_FONTS, s.font) || !oneOf(TEXT_COLORS, s.color) || typeof s.outline !== 'boolean') return no(`${at} needs a font, a colour and an outline choice from the lists`);
      v.text = o.text;
      v.style = { font: s.font, color: s.color, outline: s.outline };
    } else {
      if (typeof o.asset_id !== 'string' || !UUID.test(o.asset_id)) return no(`${at} needs a Library image`);
      v.asset_id = o.asset_id;
    }
    out.push(v);
  }
  return { ok: true, value: out };
}

/** Each logo must be an active image in the Library. `query` is the same call the routes use on `d.db`. */
export async function checkLogosActive(
  overlays: Overlay[],
  query: (sql: string, params: unknown[]) => Promise<{ rows: Array<{ media_type?: string }> }>
): Promise<{ ok: true } | { ok: false; message: string }> {
  for (const id of new Set(overlays.filter((o) => o.kind === 'logo').map((o) => o.asset_id as string))) {
    const { rows } = await query("SELECT media_type FROM media_assets WHERE id = $1 AND status = 'active'", [id]);
    if (!rows[0]) return { ok: false, message: 'A logo is not in the Library' };
    if (rows[0].media_type !== 'photo') return { ok: false, message: 'A logo must be an image' };
  }
  return { ok: true };
}
