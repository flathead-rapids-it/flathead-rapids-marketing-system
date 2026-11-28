# Service: Notifications

## Purpose

Deliver timely alerts to the right people via M365/email. Keeps the marketing manager informed without requiring them to poll dashboards.

## Delivery channels

| Channel | Use |
|---------|-----|
| M365 email | Primary; every notification type |
| In-app (dashboard) | Real-time alerts in the marketing UI |
| SMS (Twilio) | High-priority alerts only (budget overrun, failed publish) |

## Notification types

| Event trigger | Recipient | Message |
|--------------|-----------|---------|
| `media.uploaded.anonymous` (batch) | Marketing manager | "X new photos pending review" |
| `media.guard.manual_review` | Marketing manager | "1 upload flagged for review" |
| `campaign.submitted` | Approver | "Campaign [name] is waiting for your approval" |
| `campaign.approved` | Submitter | "Your campaign [name] was approved" |
| `campaign.rejected` | Submitter | "Campaign [name] was rejected: [reason]" |
| `campaign.budget.pacing_alert` | Marketing manager | "Campaign [name] is at X% spend, Y% through flight" |
| `channel.publish_failed` | Marketing manager | "Failed to publish to [channel] for [campaign]" |
| `channel.credential_expiring` | Admin | "[Channel] credentials expire in 7 days" |
| `consent.expiring_soon` | Admin | "[Player]'s consent expires in 30 days" |
| `campaign.activated` | Marketing manager | "Campaign [name] is now live" |

## Digest option

The marketing manager can opt for a daily digest instead of individual upload notifications. Digest fires at 8:00 AM local time and summarizes new uploads, pending reviews, and active campaign status.

## API Endpoints

```
POST /notify                         → send a notification (internal service call only)
  body: { type, recipient_ids, payload }

GET  /preferences/:user_id           → get notification preferences
PATCH /preferences/:user_id          → update preferences (digest vs. real-time, channels)

GET  /notifications                  → list recent notifications for current user
PATCH /notifications/:id/read        → mark read
```

## Preference model

```json
{
  "user_id": "...",
  "upload_notifications": "digest",   // "realtime" | "digest" | "off"
  "campaign_alerts": "realtime",
  "budget_alerts": "realtime",
  "sms_high_priority": true
}
```

## Dependencies

- Event bus (subscribes to events from all other services)
- Identity service (resolve user email from ID)
- M365 / SendGrid (email delivery)
- Twilio (SMS)

## Phase

Phase 2
