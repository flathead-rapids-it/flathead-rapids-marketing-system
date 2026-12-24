-- Migration 003 (ads manager): cache of place lookups (resolve()). Not authoritative: a row can be thrown away.
-- Written for Aurora DSQL (no foreign keys, ASYNC indexes). Safe to run twice.
-- rule_hash is the hash of the neutral rule; fidelity is exact | approximated | unresolved (ads-core ResolvedRule).

CREATE TABLE IF NOT EXISTS ad_geo_place (
  id                   UUID PRIMARY KEY,
  rule_hash            TEXT NOT NULL,
  platform             TEXT NOT NULL,
  platform_place_id    TEXT,
  platform_place_type  TEXT,
  label                TEXT,
  fidelity             TEXT NOT NULL DEFAULT 'exact',
  resolved_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS idx_ad_geo_place_rule ON ad_geo_place (platform, rule_hash);
