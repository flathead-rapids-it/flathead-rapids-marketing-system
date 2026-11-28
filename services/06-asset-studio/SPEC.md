# Service: Asset Studio

## Purpose

Transform catalog assets into platform-ready variants. Handles resizing, cropping, logo/overlay application, and video clip trimming. Produces the final files that Channel Publisher delivers to ad platforms.

## Platform specs managed

| Platform | Format | Dimensions |
|----------|--------|------------|
| Meta Feed (photo) | JPEG | 1080×1080, 1200×628 |
| Meta Story / Reel | MP4 / JPEG | 1080×1920 |
| Instagram Feed | JPEG | 1080×1080 |
| YouTube Thumbnail | JPEG | 1280×720 |
| YouTube Video | MP4 | 1920×1080 |
| TikTok | MP4 | 1080×1920 |
| Google Display | JPEG / PNG | Multiple (responsive) |
| Email Header | JPEG | 600×200 |
| Print (flyer) | PNG | 300dpi, various |

Specs are stored as configuration, not hardcoded, so new platforms can be added without code changes.

## Operations

| Operation | Tool |
|-----------|------|
| Resize / crop | Sharp (Node.js) — runs in AWS Lambda |
| Logo / text overlay | Sharp + custom compositing |
| Video trimming | FFmpeg Lambda layer (clips < 15 min) |
| Video thumbnail extraction | FFmpeg Lambda layer |
| Video transcode | AWS Elemental MediaConvert (longer / high-res video) |
| Template application | Sharp + template config JSON |

## Templates

A template defines:
- Background color / gradient
- Logo placement (position, size)
- Text zones (font, size, color, position)
- Overlay opacity

Templates are stored in the DB and editable by the marketing manager. A library of starter templates is seeded at setup.

## API Endpoints

```
POST /variants                       → create a variant from a catalog asset
  body: { asset_id, platform, template_id? }

GET  /variants/:id                   → get variant + download URL
GET  /assets/:asset_id/variants      → list all variants for an asset

POST /templates                      → create template
GET  /templates                      → list templates (filter by platform)
GET  /templates/:id                  → get template
PATCH /templates/:id                 → update template
DELETE /templates/:id                → delete template

POST /assets/:id/trim                → trim a video asset
  body: { start_seconds, end_seconds }
```

## Canva / Adobe Express integration (optional)

For designs beyond what templates support, the marketing manager can be handed off to Canva or Adobe Express via deep link. Completed designs are imported back as catalog assets.

## Dependencies

- Media Catalog (source assets)
- Sharp (npm, runs in Lambda)
- FFmpeg (Lambda layer)
- AWS Elemental MediaConvert (long video transcode)
- AWS S3 (store variants)
- AWS EventBridge (event bus)
- Identity service

## Phase

Phase 2
