-- Migration 001: Create users table
-- Run this against the identity service database

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

CREATE TABLE IF NOT EXISTS users (
  id           UUID PRIMARY KEY,            -- the Entra object ID (oid claim); same value in every service
  email        TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  roles        TEXT[] NOT NULL DEFAULT '{}',
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_login   TIMESTAMPTZ
);

CREATE INDEX idx_users_email ON users(email);
