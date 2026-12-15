# Email detail and the one send gate

Owner: PR 5 of the Email redesign. Page: `/mail/emails/view/?id=` (was `/mail/sends/view/`, which stays as a stub that keeps `id`, `size` and `review`).

## The page
- Status chip, type chip, progress ("Sending: 120 of 412") while queued, sending or paused. The page reloads every 10 s while the email is going out.
- The action box (`SendActions`) sits right under the status. Then the summary (subject, preview line, purpose, From, audience name linked to the group, time in the club zone), the counts, the blockers and the sample mail.
- URL state: `id`, `size=phone|desktop`, `review=1` (opens the Review modal; reload or a shared link reopens it and reads the count again).
- Unknown id: "not found" panel with a link back to the emails list. ID chip and Copy link in the header.

## The one send gate
`apps/marketing-portal/components/mail/SendActions.tsx` is the only module that calls `startSend` or `scheduleSend`. `test/mail-send-gate.test.ts` reads every file under `components/` and `app/` and fails if another file calls them (or pause, resume, unschedule, test). `cancelSend` is also allowed in `EmailsList.tsx` (removing a draft from the list, design 3.2).

One exception, admin only: the live check (`lib/mail-live-check.ts`) posts `/start`, `/test` and `/cancel` itself, for SES simulator addresses only. The test scans `components/`, `app/` and `lib/` for raw send paths and allows only `lib/mail-api.ts` and `lib/mail-live-check.ts`. It also checks that the live check refuses any address outside `simulator.amazonses.com`.

Props (design 6.1, do not change):

```ts
SendActions({ send: Send; api: MailApi; admin: boolean;
              review?: boolean; onChanged: () => void; layout: 'detail' | 'checklist' })
```

Three fixed button slots, in this order, and an empty slot keeps its place:

| Status | Slot 1 | Slot 2 | Slot 3 |
|---|---|---|---|
| draft | Review and send (test row above it) | Duplicate | Cancel |
| scheduled | Reschedule | Duplicate | Cancel schedule |
| queued, sending | Pause | Duplicate | Cancel sending |
| paused | Resume | Duplicate | Cancel sending |
| sent, canceled, failed | View report | Duplicate | (empty) |

## Review modal
- Opens with a spinner, reads `GET /sends/:id/review` and the time zone, and keeps the buttons disabled until the count is back.
- Shows: checklist (audience, From, subject, content, test), type, the purpose in a red box for a guaranteed email, the count with skipped reasons and the time it was read, the daily limit, allow-list mode, and the stopped state.
- When: send now, or a date and time in the club zone. The text says the audience is read again when sending starts, not when it is scheduled, and that an email that grew by more than 10% (at least 5 addresses) goes back to draft.
- The main button repeats the count ("Send to 412 addresses", "..., ignoring opt-outs" for guaranteed). Back to edit is on the left, the main action on the right.
- Sending stopped: Send now is disabled; Schedule stays on and the service warning shows. An admin sees Resume sending in the modal; others see "Ask an admin to resume."
- The modal passes only the count it shows. A 409 `COUNT_CHANGED` is not retried: the modal reads the new count, shows it with the read time, and waits for a new click.
- Focus is trapped in the modal, Esc closes it, and focus returns to the button that opened it.
- Slow clicks use `BusyButton` (spinner after 300 ms, "Still working..." after 3 s). Results scroll into view.

## Duplicate
Creates a new draft with the same sender, audience, content version, type and purpose (guaranteed). Name "Copy of ...". It never copies the test or the schedule. It opens on the Edit page when `EMAIL_EDIT` exists, else on the detail page.
