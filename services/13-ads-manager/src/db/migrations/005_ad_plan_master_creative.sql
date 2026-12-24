-- Migration 005 (ads manager): which master creative an ad plan uses.
-- NULL = no master chosen yet (every plan made before this migration, and every new draft). The id points at
-- creative_masters in the Asset Studio database (a different service), so there is no foreign key; the portal
-- loads the master and its ad sizes from the Studio routes.
-- Apply order: it is safe to deploy the ads API Lambda BEFORE or AFTER this file. Before: reads work (the column is
-- simply absent, shown as null) and a PATCH that sets master_creative_id fails with a database error. After: all work.
-- Safe to run twice. Aurora DSQL: one DDL statement.
ALTER TABLE ad_plans ADD COLUMN IF NOT EXISTS master_creative_id UUID;
