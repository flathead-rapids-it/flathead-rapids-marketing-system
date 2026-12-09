// Helpers the catalog routes share (moved out of routes/assets.ts unchanged, so bulk, tags and the
// search and collection routes of later PRs can use them without editing assets.ts).
import { EventBridgeClient, PutEventsCommand } from '@aws-sdk/client-eventbridge';
import type { CatalogAssetUpdatedEvent, CatalogAssetDeletedEvent, CatalogAssetPurgedEvent } from '@frys/event-schemas';
import { db } from './db/client.js';
import { viewUrl } from './view-url.js';

// The library holds photos of children. Only the marketing team may browse it.
export const TEAM = 'marketing_manager' as const;
export const FLAGS = ['pick', 'reject'] as const;

const eb = new EventBridgeClient({ region: process.env.AWS_REGION });

export const authConfig = {
  tenantId: process.env.ENTRA_TENANT_ID!,
  clientId: process.env.ENTRA_CLIENT_ID!,
};

export const withView = async <T extends { storage_key?: string | null }>(row: T) => ({
  ...row,
  view_url: await viewUrl(row.storage_key),
});

/**
 * view_url plus thumb_url (small grid copy made by Asset Studio, null when none).
 * The thumb lookup is its own query and never fails the request: before the asset_thumbs
 * migration or grants are in place, every thumb_url is simply null and the grid uses view_url.
 * Videos: when Asset Studio has made a playback copy (index at the start), view_url is that copy,
 * poster_url its frame and playback_ready true. Otherwise view_url stays the original (old videos still play).
 */
export async function withThumbs<T extends { id?: string; storage_key?: string | null; media_type?: string | null }>(rows: T[]) {
  const keys = new Map<string, string>();
  const playback = new Map<string, { playback_key: string; poster_key: string | null }>();
  if (rows.length) {
    try {
      const { rows: found } = await db.query(
        `SELECT asset_id, storage_key FROM asset_thumbs WHERE asset_id IN (${rows.map((_, i) => `$${i + 1}`).join(', ')})`,
        rows.map((r) => r.id)
      );
      for (const f of found) if (f.asset_id && f.storage_key) keys.set(String(f.asset_id), f.storage_key);
    } catch (err) {
      console.error('catalog thumb lookup failed', { err: String(err) });
    }
  }
  const videos = rows.filter((r) => r.media_type === 'video' && r.id);
  if (videos.length) {
    try {
      const { rows: found } = await db.query(
        `SELECT asset_id, playback_key, poster_key FROM asset_playback WHERE asset_id IN (${videos.map((_, i) => `$${i + 1}`).join(', ')})`,
        videos.map((r) => r.id)
      );
      for (const f of found) if (f.asset_id && f.playback_key) playback.set(String(f.asset_id), f);
    } catch (err) {
      console.error('catalog playback lookup failed', { err: String(err) });
    }
  }
  return Promise.all(
    rows.map(async (r) => {
      const copy = r.id ? playback.get(r.id) : undefined;
      return {
        ...(await withView(r)),
        ...(copy ? { view_url: await viewUrl(copy.playback_key), poster_url: await viewUrl(copy.poster_key), playback_ready: true } : {}),
        thumb_url: await viewUrl(r.id ? keys.get(r.id) : null),
      };
    })
  );
}

export async function publishEvent(
  event: CatalogAssetUpdatedEvent | CatalogAssetDeletedEvent | CatalogAssetPurgedEvent
): Promise<void> {
  await eb.send(
    new PutEventsCommand({
      Entries: [
        {
          Source: event.source,
          DetailType: event['detail-type'],
          Detail: JSON.stringify(event.detail),
          EventBusName: process.env.AWS_EVENTBRIDGE_BUS,
        },
      ],
    })
  );
}

export const isAdmin = (req: any) => (req.user?.roles ?? []).includes('admin');
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// A campaign that is waiting, approved or scheduled will post this photo. Draft and rejected ones
// do not post, and posted ones are already published, so they do not block.
// shortcut: check-then-act, not one transaction. A campaign approved in the same second can slip
// through. Post now still refuses a variant that is gone (409), so nothing posts a missing photo.
const BLOCKING = "('pending_approval', 'approved', 'scheduled')";
// A media item of an objective (planner migration 007) blocks while it waits for approval or is approved (a scheduled item is approved).
// The old campaign tables are read too until they are dropped; both parts are one UNION statement.
const ITEM_BLOCKING = "('pending_approval', 'approved')";

export async function blockingCampaigns(assetId: string): Promise<{ id: string; name: string; status: string }[]> {
  const { rows } = await db.query(
    `SELECT DISTINCT c.id, c.name, c.status
       FROM campaigns c
       JOIN campaign_assets ca ON ca.campaign_id = c.id
       JOIN asset_variants v ON v.id = ca.asset_variant_id
      WHERE v.asset_id = $1 AND c.status IN ${BLOCKING}
     UNION
     SELECT DISTINCT o.id, o.name, i.state AS status
       FROM media_items i
       JOIN objectives o ON o.id = i.objective_id
       JOIN media_item_assets ia ON ia.item_id = i.id
       JOIN asset_variants v ON v.id = ia.asset_variant_id
      WHERE v.asset_id = $1 AND i.state IN ${ITEM_BLOCKING}`,
    [assetId]
  );
  return rows;
}

/** Of these photos, the ids that a waiting, approved or scheduled campaign uses (one query, for bulk hide). */
export async function blockedAssetIds(assetIds: string[]): Promise<Set<string>> {
  if (!assetIds.length) return new Set();
  const { rows } = await db.query(
    `SELECT DISTINCT v.asset_id
       FROM campaigns c
       JOIN campaign_assets ca ON ca.campaign_id = c.id
       JOIN asset_variants v ON v.id = ca.asset_variant_id
      WHERE v.asset_id IN (${assetIds.map((_, i) => `$${i + 1}`).join(', ')}) AND c.status IN ${BLOCKING}
     UNION
     SELECT DISTINCT v.asset_id
       FROM media_items i
       JOIN media_item_assets ia ON ia.item_id = i.id
       JOIN asset_variants v ON v.id = ia.asset_variant_id
      WHERE v.asset_id IN (${assetIds.map((_, i) => `$${i + 1}`).join(', ')}) AND i.state IN ${ITEM_BLOCKING}`,
    assetIds
  );
  return new Set(rows.map((r) => String(r.asset_id)));
}

export const inUse = (res: any, rows: { name: string; status: string }[], verb: string) =>
  res.status(409).json({
    code: 'ASSET_IN_USE',
    message: `Cannot ${verb}: this photo is in a campaign that is waiting, approved or scheduled (${rows.map((r) => `${r.name}: ${r.status}`).join(', ')}). Remove it from the campaign first.`,
  });

export const audit = (type: string, assetId: string, by: string) =>
  db.query("INSERT INTO events (event_type, source, payload) VALUES ($1, 'api', $2)", [type, JSON.stringify({ asset_id: assetId, by })]);
