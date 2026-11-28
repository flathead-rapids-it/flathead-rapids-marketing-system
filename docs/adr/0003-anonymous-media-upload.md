# ADR 0003: Anonymous Media Upload with AI Moderation Gate

**Date:** 2026-11-27
**Status:** Accepted

## Context

The primary contributors of game and practice photos are parents and fans who are not staff and do not have M365 accounts. Requiring authentication would significantly reduce the volume of media submitted, defeating the purpose of the ingest system.

## Decision

Allow anonymous uploads. All anonymous uploads pass through an AI content moderation gate (Media Guard) before entering the catalog. Authenticated (M365) uploads bypass the gate or run moderation in background only.

## Consequences

**Good:**
- Maximum participation: any parent with a phone can contribute
- AI moderation catches inappropriate content before it reaches staff review
- Authenticated uploads are trusted and faster to catalog

**Bad:**
- Anonymous uploads can be spammed; rate limiting required
- AI moderation is not perfect; a manual review queue is needed for borderline content
- Storage costs increase if spam uploads are not rate-limited

## Mitigation

- Rate limit anonymous uploads by IP: max 20 files per IP per hour
- File type and size validation at the edge (before storage)
- Quarantine bucket for anonymous uploads; deleted on rejection
- Manual review UI for borderline AI verdicts
