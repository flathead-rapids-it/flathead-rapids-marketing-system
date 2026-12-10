// The Express app, without a server. api.ts runs it on AWS Lambda.
import express from 'express';
import { requireAuth } from '@frys/auth-middleware';
import { createGraph, GraphError, type FetchFn, type Graph, type GraphConfig } from './graph.js';
import { log, scrub } from './redact.js';
import { PolicyError } from './campaign.js';
import { parseInput, publish, ValidationError } from './publish.js';
import * as store from './store.js';
import { getJob } from './reel-store.js';
import { createAudioRouter } from './beats/routes.js';
import type { AnalyzerInvoker, TrackStore } from './aws.js';
import type { PollQueue } from './reel-publish.js';

export interface AppDeps {
  db: store.Queryable;
  fetch: FetchFn;
  /** Test hooks for the Graph client (poll timing). */
  graphOptions?: Partial<GraphConfig>;
  /** Queue for Reel polls. Unset: real Reels are refused. */
  queue?: PollQueue;
  /** Starts the beat analyzer. Unset: analyze is refused. */
  analyzer?: AnalyzerInvoker;
  /** Keeps our own copy of a track preview. Unset: POST /audio/:id/copy is refused. */
  tracks?: TrackStore;
  /** Called after a post goes live. Unset: Analytics links it on its own 30-minute tick. */
  onPublished?: (post: any) => Promise<void>;
}

const MAX_LIMIT = 100;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Express 4 does not catch a rejected promise. This hands it to the error handler.
const ah = (fn: (req: any, res: any) => Promise<unknown>): express.RequestHandler => (req, res, next) => { fn(req, res).catch(next); };

export function createApp(deps: AppDeps) {
  const app = express();
  app.use(express.json({ limit: '100kb' }));

  const authConfig = { tenantId: process.env.ENTRA_TENANT_ID!, clientId: process.env.ENTRA_CLIENT_ID! };
  const team = requireAuth(authConfig, 'marketing_manager'); // admin passes too
  const adminOnly = requireAuth(authConfig, 'admin');

  // Read the env on each request so a secret loaded at start-up is always seen.
  const graphConfig = () => ({
    version: process.env.META_GRAPH_VERSION || 'v23.0',
    pageId: process.env.META_PAGE_ID ?? '',
    igUserId: process.env.META_IG_USER_ID ?? '',
  });
  const graph = (): Graph | null => {
    const secret = process.env.META_SYSTEM_USER_TOKEN;
    const c = graphConfig();
    if (!secret || !c.pageId || !c.igUserId) return null;
    // One client per request: the Page access token it fetches is not kept between requests.
    return createGraph({ fetch: deps.fetch, systemToken: secret, ...c, ...deps.graphOptions });
  };

  app.get('/health', (_req, res) => res.json({ status: 'ok', service: 'channel-publisher' }));

  app.get('/channels', team, ah(async (_req, res) => {
    const g = graph();
    if (!g) {
      return res.json({
        data: (['facebook', 'instagram'] as const).map((channel) => ({
          channel, configured: false, token_valid: false, account_name: null, error: 'Meta is not configured',
        })),
      });
    }
    const data = (await g.health()).map((h) => ({ ...h, configured: true }));
    res.json({ data });
  }));

  app.post('/publish', team, ah(async (req: any, res) => {
    try {
      const input = parseInput(req.body);
      // dry_run "container" creates a container at Meta (one write, no post): admin only.
      if (input.containerMode && !(Array.isArray(req.user.roles) && req.user.roles.includes('admin'))) {
        return res.status(403).json({ code: 'FORBIDDEN', message: 'Only an admin can use dry_run "container"' });
      }
      const out = await publish(
        {
          db: deps.db, fetch: deps.fetch, graph: input.dryRun && !input.containerMode ? null : graph(), graphConfig: graphConfig(),
          imageBucket: process.env.AWS_S3_ASSETS_BUCKET, plannerUrl: process.env.PLANNER_API_URL, queue: deps.queue, onPublished: deps.onPublished,
          container: { attempts: deps.graphOptions?.pollAttempts, intervalMs: deps.graphOptions?.pollIntervalMs, sleep: deps.graphOptions?.sleep },
        },
        input,
        req.user.oid,
        req.headers.authorization
      );
      res.status(out.status).json(out.body);
    } catch (err) {
      if (err instanceof ValidationError) return res.status(400).json({ code: 'BAD_REQUEST', message: err.message });
      if (err instanceof PolicyError) return res.status(err.status).json({ code: err.code, message: err.message });
      throw err;
    }
  }));

  app.use(createAudioRouter({ db: deps.db, graph, analyzer: deps.analyzer, tracks: deps.tracks, fetch: deps.fetch, team, adminOnly }));

  app.get('/posts', team, ah(async (req, res) => {
    const q = req.query as Record<string, string>;
    if (q.campaign_id && !UUID.test(q.campaign_id)) return res.status(400).json({ code: 'BAD_REQUEST', message: 'campaign_id must be a UUID' });
    if (q.item_id && !UUID.test(q.item_id)) return res.status(400).json({ code: 'BAD_REQUEST', message: 'item_id must be a UUID' });
    if (q.post_id && !UUID.test(q.post_id)) return res.status(400).json({ code: 'BAD_REQUEST', message: 'post_id must be a UUID' });
    if (q.channel && q.channel !== 'facebook' && q.channel !== 'instagram') return res.status(400).json({ code: 'BAD_REQUEST', message: 'Unknown channel' });
    res.json(
      await store.listPosts(deps.db, {
        campaignId: q.campaign_id,
        postId: q.item_id ?? q.post_id, // an item id is stored as post_id
        channel: q.channel,
        status: q.status,
        limit: Math.min(Math.max(parseInt(q.limit, 10) || 50, 1), MAX_LIMIT),
        offset: Math.max(parseInt(q.offset, 10) || 0, 0),
      })
    );
  }));

  app.get('/posts/:id', team, ah(async (req, res) => {
    const post = UUID.test(req.params.id) ? await store.getPost(deps.db, req.params.id) : null;
    if (!post) return res.status(404).json({ code: 'NOT_FOUND', message: 'Post not found' });
    // A Reel that Meta is still processing shows its job state.
    const job = post.status === 'pending' ? await getJob(deps.db, post.id) : null;
    res.json(job ? { ...post, reel_job: { phase: job.phase, polls: job.polls, last_status: job.last_status } } : post);
  }));

  // Delete a published post on Facebook or Instagram. Admin only. Never retried: on a Meta error the row stays published.
  app.delete('/posts/:id', adminOnly, ah(async (req, res) => {
    const post = UUID.test(req.params.id) ? await store.getPost(deps.db, req.params.id) : null;
    if (!post) return res.status(404).json({ code: 'NOT_FOUND', message: 'Post not found' });
    if (post.status === 'pending' && (await getJob(deps.db, post.id))) {
      return res.status(409).json({ code: 'CONFLICT', message: 'This Reel is still processing. Wait until it finishes.' });
    }
    if (post.status !== 'published' || !post.channel_post_id) {
      return res.status(409).json({ code: 'CONFLICT', message: 'Only a published post can be deleted' });
    }
    const g = graph();
    if (!g) return res.status(503).json({ code: 'NOT_CONFIGURED', message: 'Meta is not configured' });
    try {
      await g.deletePost(post.channel_post_id);
    } catch (err) {
      return res.status(502).json({ code: 'META_ERROR', message: scrub((err as Error).message) });
    }
    res.json(await store.setPostResult(deps.db, post.id, { status: 'deleted' }));
  }));

  app.get('/campaigns/:id/publish-status', team, ah(async (req, res) => {
    if (!UUID.test(req.params.id)) return res.status(404).json({ code: 'NOT_FOUND', message: 'Campaign not found' });
    res.json({ campaign_id: req.params.id, channels: await store.statusByChannel(deps.db, req.params.id) });
  }));

  // Last stop: never echo internals or secrets.
  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    log('request failed', { error: err instanceof Error ? err.message : 'unknown', graph: err instanceof GraphError });
    res.status(500).json({ code: 'INTERNAL', message: 'Something went wrong' });
  });

  return app;
}
