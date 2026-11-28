# Service: Analytics & Reporting

## Purpose

Pull performance data from every channel, combine it with campaign goals, and present a closed-loop view: did the campaign achieve what it set out to do?

## Data sources

| Source | Method | Frequency |
|--------|--------|-----------|
| Meta Ads | Webhook + Insights API | Real-time + hourly pull |
| Google Ads | Google Ads API reporting | Hourly pull |
| YouTube | YouTube Analytics API | Daily pull |
| TikTok | TikTok Marketing API | Hourly pull |
| Amazon Ads | Amazon Ads API reporting | Daily pull |
| Email (SendGrid) | SendGrid Event Webhook | Real-time |
| SMS (Twilio) | Twilio webhook (delivery + clicks) | Real-time |
| Registrations | Webhook from registration system | Real-time |
| Donations | Webhook from donation platform | Real-time |

## Metrics tracked

### Delivery metrics (per post / ad)
- Impressions
- Reach
- Clicks
- Click-through rate (CTR)
- Video views / completion rate
- Spend (USD)
- Cost per click (CPC)
- Cost per thousand impressions (CPM)

### Conversion metrics (per campaign)
- Registrations attributed
- Donations attributed (count + USD)
- Cost per registration
- Cost per dollar donated (efficiency ratio)

### Asset metrics (per asset variant)
- Impressions across all uses
- Average CTR
- Best-performing platform
- Performance score (0–100, computed)

## Attribution model

Default: **last-click attribution** with a 7-day window. A registration or donation is attributed to the most recent ad click before conversion. Configurable to first-click or linear for specific campaigns.

## Goal tracking

Each campaign has a `goal_metric` and `goal_value`. Analytics computes:
- `actual_value`: current measured value
- `pct_complete`: actual / goal × 100
- `days_remaining`: flight_end - today
- `pace_to_goal`: projected final value at current rate

## API Endpoints

```
GET  /campaigns/:id/performance      → campaign-level metrics
  query: ?from=&to=&channel=

GET  /campaigns/:id/goal-progress    → goal vs. actual with pace projection

GET  /campaigns/:id/assets           → asset performance within a campaign

GET  /assets/:id/performance         → asset performance across all campaigns

GET  /dashboard                      → summary across all active campaigns
  Returns: active campaigns, total spend, total conversions, pacing status

POST /ingest/webhook/:channel        → receive performance webhook (internal)
POST /ingest/conversion              → receive conversion event (registration/donation)
```

## Reporting views

| View | Audience | Content |
|------|----------|---------|
| Campaign dashboard | Marketing manager | All active campaigns, goal progress, spend |
| Campaign detail | Marketing manager | Per-channel breakdown, asset performance, conversions |
| Asset library report | Marketing manager | Which assets are performing best |
| Budget report | Admin / board | Spend by campaign, channel, month |
| Fundraising report | Board | Donation campaigns: reach, donors, total raised |

## Data retention

Raw performance snapshots: 2 years.
Aggregated summaries: indefinite.

## Dependencies

- Campaign Planner (goal definitions)
- Channel Publisher (post IDs for webhook matching)
- Media Catalog (asset metadata for asset-level reporting)
- Meta, Google, YouTube, TikTok, Amazon APIs (pull)
- SendGrid webhook, Twilio webhook (push)
- Registration system webhook (external integration)
- Donation platform webhook (external integration, e.g. Great Fish Challenge)
- Event bus

## Phase

Phase 3 (paid channels + goal tracking), Phase 4 (all channels)
