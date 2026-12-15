# Emails list and calendar (`/mail/emails/`)

Owner: Email redesign PR 4. Design: `mass-email/redesign/design-v2.md`, sections 3.2 and 3.3.

## Address (all page state lives here)

`/mail/emails/?tab=all|drafts|scheduled|sent&view=calendar&month=2026-12&day=2026-12-20&q=&page=&canceled=1`

- `tab` default `all`. `view` is `list` unless `calendar`. `month` is a club-zone month, default this month. `day` opens the day list under the grid.
- `q` filters the loaded page by name or subject (the service has no search). `canceled=1` shows canceled emails under All.
- Builders: `emailsHref()` in `lib/mail-routes/emails-list.ts`.
- The old `/mail/sends/` is a stub: `status=draft|scheduled|sent` map to `tab`, `page` is kept, any other `status` stays on the stub.

## List

Columns on each row card: name with ID chip (copy), status chip, audience name, time in the club zone, delivered and bounced. Actions in fixed order: Resume or View, Duplicate, More (Cancel).

- A draft with `error` set shows "Returned to draft: <error>" (a scheduled send the sweeper sent back, design 6.2).
- No delete exists in the service. Cancel (`POST /sends/:id/cancel`) is the way to remove a draft from view. Canceled rows show only under All with "Show canceled".
- Delivered and bounced come from `GET /reports/sends` (newest 100). A row older than that shows no numbers.
- Audience name comes from `GET /groups` and `GET /segments`; a rule with no source reads "Custom audience".
- Duplicate: `POST /sends` with the same type, purpose, sender, content and audience, named "Copy of X" (`duplicateBody` in `lib/mail-calendar.ts`). It copies no test time and never schedules. It opens the copy on the detail page until the checklist (`EMAIL_EDIT`, PR 6) exists.

## Calendar

- Month grid on a wide screen, an agenda by day on a phone. Weeks start on Sunday.
- Data: scheduled, starting, sending and paused emails (`GET /sends?status=`, all pages) plus emails that started in the month (`GET /reports/sends?from&to`, PR 8a). The range is one UTC day wider on each side, then each email is placed on its **club-zone** day (setting `timezone`, default America/Denver).
- Tile = time and name, coloured by status, links to the email. More than 3 on a day: "+n more" opens `?day=`. An empty day today or later has "+ New", which links to the New email page with `?date=`.
- Drafts have no date and are not shown. Nothing is dragged.

## Not covered

- `?date=` is carried on the link, but the current New email page ignores it until PR 6.
- Reschedule is on the detail page (PR 5).
