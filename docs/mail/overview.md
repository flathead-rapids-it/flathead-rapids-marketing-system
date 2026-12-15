# Email Overview (`/mail/`)

PR 3 of the Email redesign. Code: `apps/marketing-portal/components/mail/MailHome.tsx`, helpers in `lib/mail-overview.ts`.

## Page state (in the address)
`?range=7d|30d|90d` (default 30d). Copy link keeps it. Any other value (including `1y`) shows 30d.

## Sections
| Section | Data |
|---|---|
| Alert strip | `GET /send-control`: stopped, or mode not live. Only shown when there is something to say. |
| Coming up | `GET /sends?status=scheduled`, next 3 by `scheduled_at`, club zone. Drafts to finish: `GET /sends?status=draft`. |
| Numbers | `GET /reports/totals?from&to` (PR 8a). Dates shown are the `from` and `to` the service answers (UTC days). Fallback if the call fails: three tiles summed from `GET /reports/sends?from&to`, with "Based on the last N emails". |
| Recent emails | `GET /reports/sends?limit=10`. An email that started under an hour ago says "Results are still arriving" and shows no delivered or bounced numbers. Nothing is red. |
| Needs attention | Drafts that have an `error` (returned to draft), plus bounced and spam counts from the totals. |
| Problems | `GET /suppressions` page 1 (newest 50), filtered to the range. Read only. No replies inbox and no link to any mailbox (owner ruling). Soft bounces are not in the suppression list. |

## Wording
"People reached" is the base of every percentage. "Opted out in this period" counts recipients who used the unsubscribe link (not staff adds, bounces or complaints). "Emails started" (not "sent") counts every email that left draft. Opened is an estimate. "Tracking on since 14 Dec 2026" is a constant in `lib/mail-overview.ts` (`TRACKING_SINCE`); the service does not report it.

## Empty
No recent email, no draft and nothing scheduled: one card "Send your first email".

## Not here
Alarm state (no API), Inbox, per-send opted-out.
