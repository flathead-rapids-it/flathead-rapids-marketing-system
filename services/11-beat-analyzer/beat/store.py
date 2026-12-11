"""Writes to audio_beat_grids (design 6). The Lambda role has SELECT, INSERT, UPDATE only.

Both writes are guarded by job_id, so a job that was taken over after 3 minutes cannot overwrite
the newer job's row.
"""
from __future__ import annotations

import os
from typing import Protocol


class Store(Protocol):
    def mark_ready(self, audio_id: str, job_id: str, grid: dict) -> bool: ...
    def mark_failed(self, audio_id: str, job_id: str, error: str) -> bool: ...
    def update_second(self, audio_id: str, job_id: str, grid: dict) -> bool: ...


READY_SQL = (
    "UPDATE audio_beat_grids SET status='ready', analyzer_version=%s, bpm=%s, confidence=%s, "
    "confidence_label=%s, grid=%s, analyzed_to_ms=%s, error=NULL, analyzed_at=NOW(), "
    "expires_at=NOW() + INTERVAL '90 days' WHERE audio_id=%s AND job_id=%s AND status='pending'"
)
SECOND_SQL = "UPDATE audio_beat_grids SET grid=%s WHERE audio_id=%s AND job_id=%s AND status='ready'"
FAILED_SQL = (
    "UPDATE audio_beat_grids SET status='failed', error=%s, analyzed_at=NOW() "
    "WHERE audio_id=%s AND job_id=%s AND status='pending'"
)


class PgStore:
    """psycopg connection. DSQL_ENDPOINT uses an IAM token (same env as packages/db); else DATABASE_URL."""

    def __init__(self, env=None):
        self.env = env if env is not None else os.environ

    def _connect(self):
        import psycopg

        ep = (self.env.get("DSQL_ENDPOINT") or "").strip()
        if ep:
            import boto3

            region = self.env.get("AWS_REGION") or ep.split(".")[2]
            user = self.env.get("DSQL_USER", "admin")
            client = boto3.client("dsql", region_name=region)
            if user == "admin":
                token = client.generate_db_connect_admin_auth_token(ep, region)
            else:
                token = client.generate_db_connect_auth_token(ep, region)
            return psycopg.connect(host=ep, dbname="postgres", user=user, password=token, sslmode="require",
                                   connect_timeout=10, autocommit=True)
        url = (self.env.get("DATABASE_URL") or "").strip()
        if not url:
            raise RuntimeError("No database configured. Set DSQL_ENDPOINT or DATABASE_URL.")
        return psycopg.connect(url, connect_timeout=10, autocommit=True)

    def mark_ready(self, audio_id: str, job_id: str, grid: dict) -> bool:
        from psycopg.types.json import Jsonb

        c = grid["confidence"]
        with self._connect() as conn:
            cur = conn.execute(READY_SQL, (grid["analyzer_version"], grid["bpm"], c["overall"], c["label"],
                                           Jsonb(grid), grid["analyzed_to_ms"], audio_id, job_id))
            return cur.rowcount == 1

    def mark_failed(self, audio_id: str, job_id: str, error: str) -> bool:
        with self._connect() as conn:
            cur = conn.execute(FAILED_SQL, (error[:300], audio_id, job_id))
            return cur.rowcount == 1

    def update_second(self, audio_id: str, job_id: str, grid: dict) -> bool:
        """Second finder result, written after the grid was already ready. Guarded by job_id like the other writes."""
        from psycopg.types.json import Jsonb

        with self._connect() as conn:
            return conn.execute(SECOND_SQL, (Jsonb(grid), audio_id, job_id)).rowcount == 1
