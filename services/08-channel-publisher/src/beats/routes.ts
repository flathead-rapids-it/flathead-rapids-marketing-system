// Audio routes: Meta track search and metadata, beat analysis, and the Instagram start-offset calibration.
// No Meta token and no client-supplied URL: the browser sends an audio_id only; the preview link comes
// from Meta inside this service and goes straight to the analyzer.
import express from 'express';
import { randomUUID } from 'node:crypto';
import { GraphError, type Graph } from '../graph.js';
import { log, scrub } from '../redact.js';
import type { AnalyzerInvoker, TrackStore } from '../aws.js';
import type { Queryable } from '../store.js';
import * as beats from './store.js';
import * as catalog from './catalog.js';

export interface AudioDeps {
  db: Queryable;
  graph: () => Graph | null;
  analyzer?: AnalyzerInvoker;
  tracks?: TrackStore;
  fetch?: typeof fetch;
  team: express.RequestHandler;
  adminOnly: express.RequestHandler;
}

const AUDIO_ID = /^[0-9]{1,32}$/;
/** A preview is about 1 MB (full track, HE-AAC 48 kb/s). 25 MB is a generous ceiling. */
const MAX_TRACK_BYTES = 25_000_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ah = (fn: (req: any, res: any) => Promise<unknown>): express.RequestHandler => (req, res, next) => { fn(req, res).catch(next); };
const bad = (res: express.Response, message: string) => res.status(400).json({ code: 'BAD_REQUEST', message });
const isAdmin = (req: any) => Array.isArray(req.user?.roles) && req.user.roles.includes('admin');
const metaError = (res: express.Response, err: unknown) => {
  if (err instanceof GraphError) return res.status(err.kind === 'auth' ? 503 : 502).json({ code: 'META_ERROR', message: scrub(err.message) });
  throw err;
};

/** Compact form for agents: every array and the wave data are dropped. */
function summarize(grid: any): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(grid ?? {})) if (!Array.isArray(v) && k !== 'wave') out[k] = v;
  out.beat_count = Array.isArray(grid?.beats_ms) ? grid.beats_ms.length : 0;
  if (Array.isArray(grid?.sections)) out.sections = grid.sections;
  if (Array.isArray(grid?.drops)) out.drops = grid.drops;
  if (Array.isArray(grid?.bpm_alternates)) out.bpm_alternates = grid.bpm_alternates;
  return out;
}

export function createAudioRouter(d: AudioDeps): express.Router {
  const r = express.Router();
  /** The catalog is a side record: a failed write must never break search, a pick or the beat grid. */
  const keep = async (fn: () => Promise<unknown>) => {
    try { await fn(); } catch (err) { log('catalog write failed', { error: scrub(err instanceof Error ? err.message : 'unknown') }); }
  };

  // A browser preflight carries no sign-in; API Gateway adds the CORS headers, this only has to answer 2xx before auth.
  r.options(['/audio/catalog', '/audio/:audio_id/catalog'], (_req, res) => res.sendStatus(204));

  // ---- catalog (reads our own table only: no Meta call) ------------------------------------------------------

  r.get('/audio/catalog', d.team, ah(async (req, res) => {
    const f: catalog.CatalogQuery = {};
    for (const [qk, k] of [['bpm_min', 'bpmMin'], ['bpm_max', 'bpmMax']] as const) {
      const v = req.query[qk];
      if (v === undefined || v === '') continue;
      const n = Number(v);
      if (typeof v !== 'string' || !Number.isFinite(n) || n < 0 || n > 400) return bad(res, `${qk} must be a number from 0 to 400`);
      f[k] = n;
    }
    if (req.query.q !== undefined) {
      if (typeof req.query.q !== 'string' || req.query.q.length > 100) return bad(res, 'q must be text up to 100 characters');
      f.q = req.query.q.trim();
    }
    f.analyzedOnly = req.query.analyzed === 'true';
    res.json({ data: await catalog.listCatalog(d.db, f) });
  }));

  r.patch('/audio/:audio_id/catalog', d.team, ah(async (req, res) => {
    if (!AUDIO_ID.test(req.params.audio_id)) return res.status(404).json({ code: 'NOT_FOUND', message: 'Track not found' });
    const b = req.body ?? {};
    const c: catalog.PersonCheck = {};
    if ('bpm_person' in b) {
      const v = b.bpm_person;
      if (v !== null && (typeof v !== 'number' || !Number.isFinite(v) || v < 30 || v > 300)) return bad(res, 'bpm_person must be a number from 30 to 300, or null');
      c.bpm = v === null ? null : Math.round(v * 100) / 100;
    }
    if ('mood_tag' in b) {
      if (b.mood_tag !== null && !(catalog.MOODS as readonly string[]).includes(b.mood_tag)) return bad(res, `mood_tag must be one of ${catalog.MOODS.join(', ')}, or null`);
      c.mood = b.mood_tag;
    }
    if (c.bpm === undefined && c.mood === undefined) return bad(res, 'Send bpm_person or mood_tag');
    const row = await catalog.setPersonCheck(d.db, req.params.audio_id, c);
    if (!row) return res.status(404).json({ code: 'NOT_FOUND', message: 'This track is not in the catalog yet. Search for it first.' });
    res.json(row);
  }));

  // ---- calibration (before /audio/:id so the words are not read as an id) ------------------------------------

  r.get('/audio/offset', d.team, ah(async (_req, res) => res.json(await beats.currentOffset(d.db))));

  r.post('/audio/offset-calibrations', d.adminOnly, ah(async (req, res) => {
    const b = req.body ?? {};
    if (!Number.isInteger(b.offset_ms) || b.offset_ms < -2000 || b.offset_ms > 30000) return bad(res, 'offset_ms must be an integer from -2000 to 30000');
    if (!['screen_recording', 'ear_countdown', 'manual'].includes(b.method)) return bad(res, 'method must be screen_recording, ear_countdown or manual');
    if (b.av_error_ms !== undefined && b.av_error_ms !== null && !Number.isInteger(b.av_error_ms)) return bad(res, 'av_error_ms must be an integer');
    if (b.audio_id !== undefined && b.audio_id !== null && !AUDIO_ID.test(String(b.audio_id))) return bad(res, 'audio_id must be numeric');
    for (const k of ['ig_media_id', 'notes']) {
      if (b[k] !== undefined && b[k] !== null && (typeof b[k] !== 'string' || b[k].length > 500)) return bad(res, `${k} must be text up to 500 characters`);
    }
    const row = await beats.insertCalibration(d.db, {
      offsetMs: b.offset_ms, avErrorMs: b.av_error_ms, method: b.method, audioId: b.audio_id, igMediaId: b.ig_media_id, notes: b.notes, by: req.user.oid,
    });
    res.status(201).json(row);
  }));

  r.patch('/audio/offset-calibrations/:id', d.adminOnly, ah(async (req, res) => {
    if (!UUID.test(req.params.id)) return res.status(404).json({ code: 'NOT_FOUND', message: 'Calibration not found' });
    const status = req.body?.status;
    if (status !== 'accepted' && status !== 'rejected') return bad(res, 'status must be accepted or rejected');
    const row = await beats.setCalibrationStatus(d.db, req.params.id, status);
    if (!row) return res.status(404).json({ code: 'NOT_FOUND', message: 'Calibration not found' });
    res.json(row);
  }));

  // ---- Meta tracks -----------------------------------------------------------------------------------------

  r.get('/audio/search', d.team, ah(async (req, res) => {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (q.length > 100) return bad(res, 'q is longer than 100 characters');
    const g = d.graph();
    if (!g) return res.status(503).json({ code: 'NOT_CONFIGURED', message: 'Meta is not configured' });
    try {
      const data = await g.searchAudio(q || undefined);
      await keep(() => catalog.upsertTracks(d.db, data));
      res.json({ data });
    } catch (err) { return metaError(res, err); }
  }));

  r.get('/audio/:audio_id', d.team, ah(async (req, res) => {
    if (!AUDIO_ID.test(req.params.audio_id)) return res.status(404).json({ code: 'NOT_FOUND', message: 'Track not found' });
    const g = d.graph();
    if (!g) return res.status(503).json({ code: 'NOT_CONFIGURED', message: 'Meta is not configured' });
    let track;
    try {
      track = await g.audioMeta(req.params.audio_id);
    } catch (err) {
      if (err instanceof GraphError && err.status === 404) await keep(() => catalog.markGone(d.db, req.params.audio_id));
      return metaError(res, err);
    }
    await keep(() => catalog.upsertTracks(d.db, [track]));
    const row = await beats.getGrid(d.db, req.params.audio_id);
    const beats_status = !row ? 'none' : row.status === 'pending' && row.stale ? 'failed' : row.status;
    res.json({ ...track, beats_status });
  }));

  // ---- beats -----------------------------------------------------------------------------------------------

  r.post('/audio/:audio_id/analyze', d.team, ah(async (req, res) => {
    const audioId = req.params.audio_id;
    if (!AUDIO_ID.test(audioId)) return res.status(404).json({ code: 'NOT_FOUND', message: 'Track not found' });
    const force = req.query.force === 'true';
    if (force && !isAdmin(req)) return res.status(403).json({ code: 'FORBIDDEN', message: 'Only an admin can force a new analysis' });

    const row = await beats.getGrid(d.db, audioId);
    // Cache hit: no Meta call, no analyzer call.
    if (row && row.status === 'ready' && !force && !row.expired && row.analyzer_version === beats.CURRENT_ANALYZER_VERSION) {
      await beats.touch(d.db, audioId);
      return res.json({ status: 'ready', analyzer_version: row.analyzer_version });
    }
    // A job is already running and is still fresh: join it.
    if (row && row.status === 'pending' && !row.stale) return res.status(202).json({ status: 'pending', job_id: row.job_id });

    const g = d.graph();
    if (!g) return res.status(503).json({ code: 'NOT_CONFIGURED', message: 'Meta is not configured' });
    if (!d.analyzer) return res.status(503).json({ code: 'NOT_CONFIGURED', message: 'The beat analyzer is not configured (BEAT_FUNCTION_NAME)' });

    // Claim first: one guarded write, so two callers cannot start two analyses.
    const jobId = randomUUID();
    const won = row ? await beats.takeOver(d.db, audioId, jobId, req.user.oid) : await beats.insertPending(d.db, audioId, jobId, req.user.oid);
    if (!won) {
      const now = await beats.getGrid(d.db, audioId);
      return res.status(202).json({ status: 'pending', job_id: now?.job_id ?? null });
    }

    try {
      const track = await g.audioMeta(audioId);
      if (!track.preview_url) throw new GraphError('Meta gave no preview link for this track', 'api');
      await d.analyzer.invoke({ audio_id: audioId, download_url: track.preview_url, job_id: jobId });
    } catch (err) {
      const message = scrub(err instanceof Error ? err.message : 'Analysis could not start');
      log('beat analysis did not start', { audio_id: audioId, error: message });
      await beats.markFailed(d.db, audioId, jobId, message);
      if (err instanceof GraphError) return metaError(res, err);
      return res.status(502).json({ code: 'ANALYZER_ERROR', message: 'The beat analyzer could not be started' });
    }
    res.status(202).json({ status: 'pending', job_id: jobId });
  }));

  // Keep our own copy of the track preview (for the single-file Reel preview). Reuses a stored copy. The link comes from Meta, never the client.
  r.post('/audio/:audio_id/copy', d.team, ah(async (req, res) => {
    const audioId = req.params.audio_id;
    if (!AUDIO_ID.test(audioId)) return res.status(404).json({ code: 'NOT_FOUND', message: 'Track not found' });
    if (!d.tracks || !d.fetch) return res.status(503).json({ code: 'NOT_CONFIGURED', message: 'Track copies are not configured' });
    if (await d.tracks.has(audioId)) return res.json({ status: 'stored', reused: true });
    const g = d.graph();
    if (!g) return res.status(503).json({ code: 'NOT_CONFIGURED', message: 'Meta is not configured' });
    try {
      const track = await g.audioMeta(audioId);
      if (!track.preview_url) return res.status(502).json({ code: 'META_ERROR', message: 'Meta gave no preview file for this track' });
      const got = await d.fetch(track.preview_url);
      if (!got.ok) return res.status(502).json({ code: 'META_ERROR', message: `Meta preview download answered ${got.status}` });
      const body = Buffer.from(await got.arrayBuffer());
      if (body.length === 0 || body.length > MAX_TRACK_BYTES) return res.status(502).json({ code: 'META_ERROR', message: 'The preview file has an unexpected size' });
      await d.tracks.put(audioId, body, got.headers.get('content-type') ?? 'application/octet-stream');
      res.json({ status: 'stored', reused: false, bytes: body.length });
    } catch (err) {
      if (err instanceof GraphError) return metaError(res, err);
      log('track copy failed', { audio_id: audioId, error: scrub(err instanceof Error ? err.message : 'unknown') });
      res.status(502).json({ code: 'COPY_FAILED', message: 'The track could not be copied' });
    }
  }));

  r.get('/audio/:audio_id/beats', d.team, ah(async (req, res) => {
    const audioId = req.params.audio_id;
    if (!AUDIO_ID.test(audioId)) return res.status(404).json({ code: 'NOT_FOUND', message: 'Track not found' });
    const row = await beats.getGrid(d.db, audioId);
    if (!row) return res.status(404).json({ code: 'NOT_FOUND', message: 'No analysis was requested for this track' });
    if (row.status === 'pending') {
      if (!row.stale) return res.status(202).json({ status: 'pending' });
      return res.json({ status: 'failed', error: 'The analysis took too long. Try again.' });
    }
    if (row.status === 'failed') return res.json({ status: 'failed', error: row.error ?? 'Analysis failed' });
    if (row.expired) { // lazy delete: the next analyze recomputes it
      await beats.deleteGrid(d.db, audioId);
      return res.status(404).json({ code: 'NOT_FOUND', message: 'The analysis expired. Analyze the track again.' });
    }
    await beats.touch(d.db, audioId);
    await keep(() => catalog.upsertAnalysis(d.db, audioId, row.grid, row.analyzer_version));
    const grid = { ...row.grid, status: 'ready', audio_id: audioId };
    res.json(req.query.summary === 'true' ? summarize(grid) : grid);
  }));

  return r;
}
