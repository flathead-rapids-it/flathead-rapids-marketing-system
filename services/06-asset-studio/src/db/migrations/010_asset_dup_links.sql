-- Migration 010: hidden duplicate photos (duplicate photo plan, PR 1).
-- One row per HIDDEN copy. The copy that stays visible (the keeper) has no row of its own: it is named by keeper_id.
-- Nothing is ever deleted for a duplicate. The original file stays in S3 so old Reels still play.
-- state: 'hidden' = out of the Library list, search and Reel picker. 'undone' = a person brought it back.
-- kind: 'exact' = same SHA-256. 'near' = same picture at another size or quality (look-alike hash, then confirmed).
-- Aurora DSQL: no foreign keys, no defaults that need a function call beyond NOW(), async indexes.
CREATE TABLE IF NOT EXISTS asset_dup_links (
  asset_id        UUID PRIMARY KEY,
  keeper_id       UUID NOT NULL,
  cluster_id      UUID NOT NULL,
  kind            TEXT NOT NULL CHECK (kind IN ('exact', 'near')),
  state           TEXT NOT NULL DEFAULT 'hidden' CHECK (state IN ('hidden', 'undone')),
  reason          TEXT NOT NULL,
  phash_distance  INTEGER,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  undone_at       TIMESTAMPTZ,
  undone_by       TEXT
);

CREATE INDEX ASYNC IF NOT EXISTS idx_asset_dup_links_keeper ON asset_dup_links(keeper_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_asset_dup_links_cluster ON asset_dup_links(cluster_id);
