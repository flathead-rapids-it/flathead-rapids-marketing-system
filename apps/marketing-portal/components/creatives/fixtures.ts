/**
 * Contract fixtures for the Creatives pages. `CONTRACT_*` is a copy of services/06-asset-studio/openapi/creatives.fixtures.json
 * (test/creatives-fixtures.test.ts fails when the two differ). `EXTRA_VARIANTS` are portal-only rows that show the check states.
 */
import type { Master, Variant, VariantFiles } from './model';

export const CONTRACT_MASTERS = {
  "reel_clear": {
    "id": "6f1a2b3c-0000-4000-8000-000000000001",
    "objective_id": "0b7e1c2d-0000-4000-8000-0000000000aa",
    "name": "Spring signups Reel",
    "kind": "video",
    "media_version": 2,
    "copy_version": 3,
    "source": {
      "kind": "reel",
      "reel_render_id": "9a8b7c6d-0000-4000-8000-000000000010",
      "clean_render_id": "9a8b7c6d-0000-4000-8000-000000000011"
    },
    "source_version": "reel-spec:2026-12-20T10:00:00Z",
    "focal": {
      "box": {
        "x": 0.3,
        "y": 0.2,
        "w": 0.4,
        "h": 0.3
      },
      "source": "faces"
    },
    "logo_asset_id": "5c5c5c5c-0000-4000-8000-000000000020",
    "overlays": [],
    "copy": {
      "business_name": "Flathead Rapids",
      "headlines": [
        "Join the Rapids",
        "Spring signups are open"
      ],
      "long_headlines": [
        "Spring signups are open for every age group"
      ],
      "descriptions": [
        "Sign up your player today."
      ],
      "primary_texts": [
        "Spring signups are open."
      ],
      "cta": "sign_up",
      "landing_url": "https://flatheadrapids.com/signup",
      "utm": {
        "source": "meta",
        "medium": "paid",
        "campaign": "spring"
      },
      "language": "en"
    },
    "audio_policy": "none",
    "audio_asset_id": null,
    "asset_ids": null,
    "ai_generated_assets": false,
    "consent_state": "clear",
    "consent_verified_at": "2026-12-24T18:00:00.000Z",
    "status": "ready",
    "created_by": "u1",
    "created_at": "2026-12-24T17:00:00.000Z",
    "updated_at": "2026-12-24T18:00:00.000Z"
  },
  "photo_consent_unknown": {
    "id": "6f1a2b3c-0000-4000-8000-000000000002",
    "objective_id": null,
    "name": "Team photo",
    "kind": "image",
    "media_version": 1,
    "copy_version": 1,
    "source": {
      "kind": "photo",
      "asset_id": "5c5c5c5c-0000-4000-8000-000000000030"
    },
    "source_version": null,
    "focal": null,
    "logo_asset_id": null,
    "overlays": [],
    "copy": {},
    "audio_policy": "none",
    "audio_asset_id": null,
    "asset_ids": [
      "5c5c5c5c-0000-4000-8000-000000000030"
    ],
    "ai_generated_assets": false,
    "consent_state": "unknown",
    "consent_verified_at": null,
    "status": "draft",
    "created_by": "u1",
    "created_at": "2026-12-24T17:30:00.000Z",
    "updated_at": "2026-12-24T17:30:00.000Z"
  }
} as unknown as Record<string, Master>;

export const CONTRACT_VARIANTS = {
  "valid": {
    "id": "7a000000-0000-4000-8000-000000000001",
    "master_id": "6f1a2b3c-0000-4000-8000-000000000001",
    "media_version": 2,
    "copy_version": 3,
    "slot_id": "meta.ig_reels.video",
    "spec_version": "1.0.0",
    "spec_hash": "b01856d756f640c5",
    "status": "valid",
    "blocked_reason": null,
    "stale_reason": null,
    "render_tier": "derive",
    "profile": "silent",
    "storage_key": "creatives/6f1a2b3c-0000-4000-8000-000000000001/v2/meta.ig_reels.video-1080x1920-b01856d7.mp4",
    "poster_key": "creatives/6f1a2b3c-0000-4000-8000-000000000001/v2/meta.ig_reels.video-1080x1920-b01856d7.jpg",
    "width": 1080,
    "height": 1920,
    "duration_ms": 30000,
    "size_bytes": 12000000,
    "copy_used": {
      "primary_text": "Spring signups are open."
    },
    "crop": null,
    "checks": [
      {
        "id": "duration",
        "rule": "duration",
        "level": "error",
        "ok": true,
        "tag": "V",
        "message": "30 s is inside 0 to 15 minutes"
      }
    ],
    "platform_refs": {},
    "error": null,
    "created_at": "2026-12-24T18:10:00.000Z",
    "updated_at": "2026-12-24T18:12:00.000Z"
  },
  "rendering": {
    "id": "7a000000-0000-4000-8000-000000000002",
    "master_id": "6f1a2b3c-0000-4000-8000-000000000001",
    "media_version": 2,
    "copy_version": 3,
    "slot_id": "tiktok.in_feed.video_9x16",
    "spec_version": "1.0.0",
    "spec_hash": "e0879aa4abcdc0e0",
    "status": "rendering",
    "blocked_reason": null,
    "stale_reason": null,
    "render_tier": null,
    "profile": null,
    "storage_key": null,
    "poster_key": null,
    "width": null,
    "height": null,
    "duration_ms": null,
    "size_bytes": null,
    "copy_used": null,
    "crop": null,
    "checks": [],
    "platform_refs": {},
    "error": null,
    "created_at": "2026-12-24T18:10:00.000Z",
    "updated_at": "2026-12-24T18:10:00.000Z"
  },
  "stale_spec_changed": {
    "id": "7a000000-0000-4000-8000-000000000003",
    "master_id": "6f1a2b3c-0000-4000-8000-000000000001",
    "media_version": 2,
    "copy_version": 3,
    "slot_id": "meta.fb_reels.video",
    "spec_version": "0.9.0",
    "spec_hash": "0000000000000000",
    "status": "valid_unverified",
    "blocked_reason": null,
    "stale_reason": "spec_changed",
    "render_tier": "derive",
    "profile": "silent",
    "storage_key": "creatives/6f1a2b3c-0000-4000-8000-000000000001/v2/meta.fb_reels.video-1080x1920-00000000.mp4",
    "poster_key": null,
    "width": 1080,
    "height": 1920,
    "duration_ms": 30000,
    "size_bytes": 12000000,
    "copy_used": null,
    "crop": null,
    "checks": [],
    "platform_refs": {},
    "error": null,
    "created_at": "2026-12-23T18:10:00.000Z",
    "updated_at": "2026-12-24T18:30:00.000Z"
  },
  "blocked_copy": {
    "id": "7a000000-0000-4000-8000-000000000004",
    "master_id": "6f1a2b3c-0000-4000-8000-000000000001",
    "media_version": 2,
    "copy_version": 3,
    "slot_id": "google.dg.image_4x5",
    "spec_version": "1.0.0",
    "spec_hash": "1438f31cc32f5304",
    "status": "blocked",
    "blocked_reason": "copy_too_long",
    "stale_reason": null,
    "render_tier": null,
    "profile": null,
    "storage_key": null,
    "poster_key": null,
    "width": null,
    "height": null,
    "duration_ms": null,
    "size_bytes": null,
    "copy_used": null,
    "crop": null,
    "checks": [],
    "platform_refs": {},
    "error": null,
    "created_at": "2026-12-24T18:10:00.000Z",
    "updated_at": "2026-12-24T18:10:00.000Z"
  },
  "blocked_consent_unknown": {
    "id": "7a000000-0000-4000-8000-000000000005",
    "master_id": "6f1a2b3c-0000-4000-8000-000000000002",
    "media_version": 1,
    "copy_version": 1,
    "slot_id": "google.dg.image_4x5",
    "spec_version": "1.0.0",
    "spec_hash": "1438f31cc32f5304",
    "status": "blocked",
    "blocked_reason": "consent_unknown",
    "stale_reason": null,
    "render_tier": null,
    "profile": null,
    "storage_key": null,
    "poster_key": null,
    "width": null,
    "height": null,
    "duration_ms": null,
    "size_bytes": null,
    "copy_used": null,
    "crop": null,
    "checks": [],
    "platform_refs": {},
    "error": null,
    "created_at": "2026-12-24T17:40:00.000Z",
    "updated_at": "2026-12-24T17:40:00.000Z"
  }
} as unknown as Record<string, Variant>;

export const CONTRACT_URL = {
  "url": "https://signed.example/creatives/6f1a2b3c-0000-4000-8000-000000000001/v2/meta.ig_reels.video-1080x1920-b01856d7.mp4",
  "poster_url": "https://signed.example/creatives/6f1a2b3c-0000-4000-8000-000000000001/v2/meta.ig_reels.video-1080x1920-b01856d7.jpg"
} as VariantFiles;
