# Service: Channel Publisher

## Purpose

Deliver campaign assets to each channel — organic posts and paid ads. Manages credentials for each platform, handles platform-specific API calls, and records what was published where.

## Supported channels

| Channel | Type | API |
|---------|------|-----|
| Meta (Facebook + Instagram) | Organic + Paid | Meta Marketing API v20+ |
| Google | Paid | Google Ads API v16 |
| YouTube | Organic + Paid | YouTube Data API v3 + Google Ads API |
| TikTok | Organic + Paid | TikTok Marketing API |
| Amazon Ads | Paid | Amazon Ads API |
| Email | Organic | Microsoft 365 / SendGrid |
| SMS | Organic | Twilio |

## Channel credential model

Each channel has a `ChannelCredential` record that stores:
- Account / page / ad account IDs
- A reference to the token in AWS Secrets Manager (never the token itself in the DB)
- Token expiry (publisher refreshes before expiry where possible)

## Publishing flow

1. Campaign Planner fires `campaign.activated`
2. Publisher receives event, reads campaign + assets
3. For each channel in campaign scope:
   a. Fetch asset variant for that platform from Asset Studio
   b. Retrieve credential from AWS Secrets Manager
   c. Call platform API to create post or ad
   d. Record `PublishedPost` with platform's returned ID
   e. Fire `channel.published` event
4. On failure: retry 3×, then fire `channel.publish_failed` and notify

## Organic post behavior

- Scheduled posts: publisher queues them and fires at the scheduled time
- Immediate posts: publish on activation
- Supported: image posts, video posts, link posts (with open graph preview)

## Paid ad behavior

- Creates ad campaign → ad set → ad creative → ad on the platform
- Audience targeting translated from campaign JSON to platform-specific format
- Budget set at ad set level; daily cap computed from campaign total + flight dates
- Ad status monitored; paused if campaign is paused

## Platform-specific notes

### Meta
- Requires Business Manager account + Ad Account
- Page access token for organic; system user token for ads
- Image ads: upload to Meta asset library first, then reference

### Google / YouTube
- Google Ads API for search/display ads
- YouTube Data API for organic video uploads
- Linked account required (Google Ads ↔ YouTube channel)

### TikTok
- TikTok Business Account required
- Organic posts via Content Posting API
- Ads via TikTok Marketing API (Campaign → Ad Group → Ad)

### Amazon Ads
- Sponsored Products / Sponsored Display (less relevant for a soccer org; consider for event promotion on Amazon local)
- DSP for broader awareness

### Email (Amazon SES / M365)
- Amazon SES for bulk sends ($0.10/1,000 emails); M365 for small targeted sends
- Subscriber list managed externally (from registration system) or manually imported

### SMS (Twilio)
- Short message + link; link tracks clicks via Analytics
- Opt-in list required; never send unsolicited SMS

## API Endpoints

```
GET  /channels                        → list configured channels + status
POST /channels/:channel/credentials   → store/update credentials (admin only)

POST /publish                         → manually trigger publish for a campaign
  body: { campaign_id, channels?: [] }

GET  /posts                           → list published posts (filter by campaign, channel, status)
GET  /posts/:id                       → get post detail
POST /posts/:id/retry                 → retry a failed post

GET  /campaigns/:id/publish-status    → summary of publish status per channel
```

## Events emitted

| Event | Payload |
|-------|---------|
| `channel.published` | `{ post_id, campaign_id, channel, channel_post_id }` |
| `channel.publish_failed` | `{ campaign_id, channel, error, attempt }` |
| `channel.credential_expiring` | `{ channel, expires_at }` |

## Dependencies

- Campaign Planner
- Asset Studio (variants)
- Identity service
- AWS Secrets Manager (ad platform credentials)
- AWS EventBridge (event bus)
- Meta Marketing API
- Google Ads API
- YouTube Data API
- TikTok Marketing API
- Amazon Ads API
- Amazon SES (bulk email)
- Twilio (SMS)

## Phase

Phase 2 (organic: Meta, YouTube), Phase 3 (paid: Meta, Google), Phase 4 (TikTok, Amazon, Email, SMS)
