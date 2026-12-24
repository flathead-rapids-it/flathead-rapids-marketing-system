-- Migration 004 (ads manager): the plan hash that the approver saw (review M2).
-- The executor compares it with the plan's current hash before every create and activation, so an edit after
-- approval stops the plan until it is approved again. NULL = never approved with a hash (the executor refuses it).
-- Safe to run twice. Aurora DSQL: one DDL statement.
ALTER TABLE ad_plans ADD COLUMN IF NOT EXISTS approved_plan_hash TEXT;
