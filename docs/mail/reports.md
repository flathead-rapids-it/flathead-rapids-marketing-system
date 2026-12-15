# Reports (`/mail/reports/`)

Owner: Email redesign PR 8b. Design: `mass-email/redesign/design-v2.md`, sections 7.3, 7.4 and 8.

## Reports list

`/mail/reports/?tab=sent|problems&range=7d|30d|90d|1y&kind=marketing|guaranteed&q=&page=`

- Builder: `reportsHref()` in `lib/mail-routes/reports.ts`. Defaults (`sent`, `30d`) are left out.
- **Sent**: one row per email that started in the range (`GET /reports/sends?from&to&limit=50&offset`). The service has no kind filter, no search and no total, so `kind` and `q` filter the loaded page and paging stops at a short page. Row: name link, ID chip, status, kind, start time in the club zone, delivered, bounced, complaints and their rates.
- Above the rows: the period's numbers from `GET /reports/totals` (PR 8a), with the `from` and `to` the answer returns (UTC days). Words: "people reached", "Opted out in this period", "sends started" (it counts failed and canceled sends). Clicked and Opened (estimate) are hidden when `tracking_on` is false. If the totals call fails, the list still shows.
- A send that started less than an hour ago shows "Results are still arriving" and no red or complaint flag (`isYoung`, 1 hour).
- **Problems** (read only): blocked addresses added since the first day of the range (`GET /suppressions`, newest first, up to 5 pages of 50, stops at the first older page), each linking to the opted-out page, the person and the email's report. Plus drafts that carry an `error` (scheduled sends the sweeper sent back, first 3 pages of drafts). A soft bounce or a delivery delay is not in it. There is no mailbox link.

## One email's report

`/mail/reports/view/?id=&tab=summary|people|links&status=`

- Builder: `reportHref(id, { tab, status })`.
- Top: name, ID chip, status, kind, start time. Top right: Duplicate (`POST /sends` with `duplicateBody`, then `copyHref`) and Open the email.
- Numbers: Delivered, Bounced (hard and soft), Complaints, and Clicked and Opened (estimate) once tracking has counted something. Two columns on a phone.
- Summary: skipped by reason, everything else. Links: top links only (the service has no click map and no list of who clicked). People: recipients (`GET /sends/:id/recipients`, up to 500, filter by status only, no search, no export).
- Polls every 15 seconds while the send is queued or sending.
- Not shown: "Opted out" for one email. No route gives it. Skipped addresses with reason Unsubscribed are listed in Summary instead.

## Files

`components/mail/ReportsList.tsx`, `ProblemsList.tsx`, `ReportView.tsx`; `lib/mail-api-reports.ts` (helpers, recipients call, problems call); `lib/mail-routes/reports.ts`; `test/mail-pages-reports.test.ts`; `test/e2e/mail-screens-reports.mjs`.
