# Data Model

Each service owns its own database. No service reads another's DB directly — it calls the owning service's API.

---

## Identity & Roles

Sourced from Microsoft Entra ID. Roles are Entra app roles, read from the token's `roles` claim; no local table decides a role (docs/adr/0002-microsoft-entra-id-for-auth.md).
The only identity table that is used is `role_audit` (migration 002): one append-only row per role change made on Settings > Users and roles. The `users` table below is **not used**: nothing writes it and nothing reads it to authorize.

```
User
  id              UUID (the Entra object ID, `oid` claim; used as the user key in every service)
  email           string
  display_name    string
  roles           string[]  (admin | marketing_manager | volunteer) -- unused; the real value is the token's `roles` claim
  created_at      timestamp
  last_login      timestamp
```

---

## Media Ingest

```
UploadSession
  id              UUID
  user_id         UUID | null  (null = anonymous)
  source          enum(web | email | sms | mobile)
  status          enum(pending | processing | complete | rejected)
  files           UploadedFile[]
  created_at      timestamp

UploadedFile
  id              UUID
  session_id      UUID
  original_name   string
  mime_type       string
  size_bytes      int
  storage_key     string   (quarantine bucket path)
  checksum        string   (SHA-256, for dedup)
  guard_status    enum(pending | approved | rejected | manual_review)
  created_at      timestamp
```

---

## Media Guard

```
ModerationResult
  id              UUID
  file_id         UUID
  model_version   string
  scores          JSON     (e.g. { "explicit": 0.02, "violence": 0.01 })
  verdict         enum(approved | rejected | manual_review)
  reviewed_by     UUID | null
  reviewed_at     timestamp | null
  created_at      timestamp
```

---

## Consent & Rights

```
ConsentRecord
  id              UUID
  player_id       UUID
  player_name     string
  guardian_name   string
  guardian_email  string
  consented_uses  string[]  (e.g. ["social_media", "paid_ads", "print"])
  signed_at       timestamp
  expires_at      timestamp | null
  revoked_at      timestamp | null
  document_url    string   (signed waiver PDF)

AssetConsentLink
  asset_id        UUID     (references MediaAsset)
  player_id       UUID
  verified_by     UUID     (staff member who confirmed)
  verified_at     timestamp
```

---

## Media Catalog

```
MediaAsset
  id              UUID
  file_id         UUID     (from Ingest)
  title           string
  description     string
  media_type      enum(photo | video | document)
  tags            string[]
  ai_tags         string[]  (auto-generated)
  event_id        UUID | null
  captured_at     timestamp
  sort_at         timestamp  (captured_at, else created_at; set by the app; the Library "taken" order, paged by (sort_at, id))
  uploaded_by     UUID | null
  consent_status  enum(pending | cleared | blocked)
  storage_url     string   (CDN URL after clearing quarantine)
  created_at      timestamp
  updated_at      timestamp

UsageRecord
  id              UUID
  asset_id        UUID
  used_in         enum(campaign | social_post | email | print | other)
  reference_id    UUID     (campaign ID, post ID, etc.)
  used_at         timestamp
  used_by         UUID
```

---

## Asset Studio

```
AssetVariant
  id              UUID
  source_asset_id UUID
  platform        enum(meta_feed | meta_story | youtube_thumb | tiktok | google_display | email | print)
  width           int
  height          int
  format          string   (jpg | mp4 | png | gif)
  storage_url     string
  template_id     UUID | null
  created_by      UUID
  created_at      timestamp

Template
  id              UUID
  name            string
  platform        string
  thumbnail_url   string
  config          JSON     (overlay positions, font choices, color tokens)
  created_by      UUID
  created_at      timestamp

ReelRender                       (table reel_renders, migrations 004 and 005)
  id              UUID
  kind            enum(video | slideshow)
  spec            JSON     (video: asset_id, start_ms, end_ms, crop{x,y,w,h};
                            slideshow: photos[{variant_id, ms}], motion, fade_ms)
  status          enum(pending | processing | complete | failed)
  storage_key     string | null   (reels/<id>.mp4 in the library bucket)
  poster_key      string | null   (reels/<id>.jpg)
  width, height   int | null      (1080 x 1920 when complete)
  duration_ms     int | null
  size_bytes      bigint | null
  error           string | null   (plain sentence, set when failed)
  created_by      string          (Entra oid)
  created_at      timestamp
  updated_at      timestamp
  title, audio_id, audio_title, audio_artist   string | null   (migration 005; from POST /reels meta)
  photo_count     int | null      (slideshow photos)
  archived_at     timestamp | null  (hidden from the library; PATCH /studio/v1/reels/:id)
  GET /studio/v1/reels adds a posts summary per Reel and GET /reels/:id/usage lists campaigns and posts
  (Studio reads published_posts, SELECT only).
  Deleted with DELETE /studio/v1/reels/:id: files first (mp4, poster), then the row. Refused while it renders
  and while campaign_reels.render_id points at it (Studio reads campaign_reels and campaigns, read-only).
```

---

## Campaign Planner

```
Campaign
  id              UUID
  name            string
  objective       enum(competitive_registration | rec_registration | tournament | donation | awareness)
  status          enum(draft | pending_approval | approved | active | paused | complete)
  media_type      enum(free | paid | both)
  post_kind       NULL | image | reel   (reel: content is in CampaignReel, not CampaignAsset)
  budget_total    decimal | null
  budget_spent    decimal
  flight_start    date
  flight_end      date
  target_audience JSON     (age range, geography, interests)
  goal_metric     string   (e.g. "registrations", "donations_usd")
  goal_value      decimal
  created_by      UUID
  approved_by     UUID | null
  created_at      timestamp
  updated_at      timestamp

CampaignAsset
  campaign_id     UUID
  asset_variant_id UUID
  added_by        UUID
  added_at        timestamp

CampaignReel                 (one per reel campaign; migration 004)
  campaign_id     UUID PK
  render_id       UUID       (Asset Studio reel_renders.id)
  audio_id        string | null   (Meta audio id; Instagram only)
  audio_title, audio_artist string | null; audio_duration_ms int | null
  audio_volume, video_volume int 1-100 | null   (set only with audio_id)
  share_to_feed   bool; cover_ms int | null; is_ai_generated bool
  added_by        UUID
  added_at        timestamp

CampaignPost                 (migration 005; nothing reads it until flag POSTS_READ_V2 is on)
  id              UUID PK    (legacy rule: a campaign that existed before migration 006 has post id = campaign id)
  campaign_id     UUID
  kind            image | carousel | reel | story   (validated in code, no CHECK)
  channels        JSON list of facebook | instagram
  caption         string
  paid            bool; paid_budget decimal | null   (a plan only. Nothing spends money.)
  position        int
  state           draft | ready | posted             (approval stays on the campaign)
  composed_by     human | ai | null
  created_by, created_at, updated_at

CampaignPostAsset  (post_id, asset_variant_id) PK; caption, channels, position, overlay JSON, added_by, added_at
CampaignPostReel   post_id PK; same columns as CampaignReel
CampaignPostSchedule  (post_id, channel) PK; campaign_id + the columns of campaign_schedules
```

Migration 006 copies the legacy rows with INSERT ... ON CONFLICT DO NOTHING. Old tables are never changed or dropped.
Check it, read only: `node scripts/check-posts-backfill.mjs --dsql <endpoint>`.

Planner (P4): every legacy write (campaign create/patch/delete, photos, reel) is mirrored into the posts tables (dual write, best effort, logged on failure; the old tables stay the truth). `GET /campaigns/:id/posts` reads the campaign's own post from the old tables when `POSTS_READ_V2` is not `true`, from the posts tables when it is. Extra posts exist only in the posts tables. Terraform variable `posts_read_v2` (default false) sets the env var.

Schedules (P5): the campaign's own post keeps its schedule in `campaign_schedules`, its timer name `post-<campaign id>-<channel>` and its Publisher key `<campaign id>:<channel>:<attempt>`, so a schedule made before posts existed fires exactly as before. A timer event without `post_id`, or with `post_id` = campaign id, is the own post. An extra post keeps its schedule in `campaign_post_schedules` (key post, channel), timer `post-<post id>-<channel>`, event `post_id`, Publisher key `<post id>:<channel>:<attempt>`. The copy of the own post's schedule made by planner migration 006 is a snapshot that never fires. The campaign becomes `posted` when the own post and every extra post are done. Post now on an extra post is a schedule row for this moment, fired the same way. Known limit: Post now on the campaign's own post (old route) marks the whole campaign `posted` on its first success, so extra posts of that campaign can no longer fire. Post the extra posts first, or schedule.

---

## Channel Publisher

```
PublishedPost
  id              UUID
  campaign_id     UUID
  channel         enum(meta | google | youtube | tiktok | amazon | email | sms)
  channel_post_id string   (platform's own ID)
  asset_variant_id UUID
  status          enum(scheduled | published | failed)
  scheduled_at    timestamp
  published_at    timestamp | null
  error           string | null

ChannelCredential
  id              UUID
  channel         string
  account_id      string
  token_ref       string   (Key Vault secret name, never the token itself)
  expires_at      timestamp | null
  created_at      timestamp
```

---

## Analytics & Reporting

```
PerformanceSnapshot
  id              UUID
  post_id         UUID
  snapshot_at     timestamp
  impressions     int
  clicks          int
  spend_usd       decimal
  conversions     int
  conversion_type string   (registration | donation | click)
  revenue_usd     decimal | null
  source          string   (platform API pull)

CampaignGoalProgress
  campaign_id     UUID
  measured_at     timestamp
  goal_metric     string
  goal_value      decimal
  actual_value    decimal
  pct_complete    decimal
```

---

## Objectives (planner migration 007, analytics migration 002)

An Objective is what the club wants to reach. It holds KPIs and many media items (a Post, a Reel, later an Ad).
The old `campaigns` and `campaign_*` tables stay until the contract step, then they are dropped.

```
objectives        id, name, objective_type (awareness|signups|engagement|event|custom), goal_statement,
                  start_date, end_date (NULL = ongoing), status (draft|active|paused|ended|archived), created_by
objective_kpis    objective_id, metric, label, source (meta_insights|signup_events), target_value (NULL = track only),
                  target_by, period (objective|week|month), is_primary, position
media_items       id, objective_id, kind (image|reel), channels, caption, link_url,
                  state (draft|pending_approval|approved|rejected|posted), approved_by (an admin)
media_item_assets / media_item_reels / media_item_schedules (item_id, channel) / media_item_events (append-only)
signup_events     (Analytics) objective_id, item_id, source, quantity, occurred_on, external_ref, utm. Counts only, no personal data.
```

Rules: every media item needs approval by an admin. Published posts keep `published_posts.post_id` = the item id and
`campaign_id` = the objective id. Reach of an objective is the sum of per item reach and may count a person twice.
Grants for these tables are in `scripts/lib/db-roles.mjs`; check the state with `scripts/check-objective-model.mjs`.

**Contract step (planner migration 008).** The old tables `campaigns`, `campaign_assets`, `campaign_reels`, `campaign_approvals`,
`campaign_events`, `campaign_schedules`, `campaign_posts`, `campaign_post_assets`, `campaign_post_reels` and `campaign_post_schedules`
are dropped. The sections above that describe them are history. `published_posts` is kept: rows from before the objective model
have no media item (their `post_id` is not a `media_items.id`) and stay as history. The export of the old rows is in
`.review/objective-legacy-export/`. The flag `POSTS_READ_V2` and `scripts/check-posts-backfill.mjs` are removed.
