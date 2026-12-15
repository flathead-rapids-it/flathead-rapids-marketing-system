# Create flow: Start step and checklist (Email redesign PR 6)

Pages: `/mail/emails/new/` (Start step) and `/mail/emails/edit/` (checklist). Constants: `EMAIL_NEW`, `EMAIL_EDIT` (`apps/marketing-portal/lib/mail-routes/compose.ts`). The old `/mail/sends/new/` is a stub: `content` becomes `template`, `date` is kept, wizard steps and choices are dropped.

Code: `components/mail/EmailStart.tsx`, `EmailChecklist.tsx`, `ComposePickers.tsx` (From and To pickers, used by both); `lib/mail-api-compose.ts` (calls and rules). The old `SendWizard.tsx` and the `WIZARD_*` words are gone.

## Start step

Address: `?template=<message id>|blank&from=<email id>&date=YYYY-MM-DD`, all optional. A value that is not shaped right counts as missing.

- Fields: name, type (marketing or guaranteed), purpose (guaranteed only, 5 or more characters), words (a template, a past email, or blank), From, To.
- Type follows a template whose layout is of the other kind, and says so. The From list shows only active email senders of the chosen type. The To list is one group or segment, with the count read now. There is no "do not send to" field: the service audience has no exclude rule, so that stays a People job (make a segment).
- A past email gives its type, From, audience and purpose. It never gives the test time or the schedule.
- **Create and continue** (one button, spinner, no reload): (1) make a message "Email: <name>" and save one version with the chosen words, (2) hide that message (`PATCH /contents/:id {archived:true}`, so the Templates library does not fill up; a failure here does not stop the draft), (3) `POST /sends`, (4) `router.push` to the checklist with `?id=&content=`. If step 3 fails, the form stays filled and a retry reuses the message from step 1.
- Blank starts from the empty slots of a chosen layout (approved layouts only for service messages).

## Checklist

Address: `?id=<email>&step=to|from|subject|content|test|schedule&review=1&content=<message id>&date=&preview=1&size=`. `step` is the open row. `content` is the message that holds the words (a send stores only the version id). Without it the page looks for the message that has that version (per-email copies first, 40 at most). A draft whose words cannot be found shows a Problem on Content and cannot edit them.

- Rows: To, From, Subject, Content, Test, Schedule. Each shows To do, Done or Problem. Edit opens the panel in place and scrolls it into view. Schedule is information only: the time is chosen in Review (SendActions).
- **Saving is on a click, never on a timer**: Done on a panel or Save draft saves everything that changed. Words become one new version of the email's own message, then one `PATCH /sends/:id` carries only the changed keys (`name`, `sender_id`, `audience`, `purpose` for guaranteed, `content_version_id`). Subject and preheader are not sent: the service recopies them. A changed sender, audience or words clears the test (the service rule); the Test row then says "You changed the email after the last test. Send a new test." Leaving with unsaved changes asks once (the browser's question).
- Footer (sticky, above the phone tab bar): saved time, Save draft, Review and send. Review and send is disabled with the reason ("Missing: Test", "Save your changes first.").
- Test, Review, Send now and Schedule are `SendActions` (layout `checklist`). This page never calls them. After the email leaves the draft state the page goes to its detail page.
- Preview: right side on a wide screen, a Preview button (full screen, `?preview=1`) on a phone. Drawn by the mail service 500 ms after the last key press.
- "Save as template" copies the words into a new template that stays in the library. Changes on this page never change a template.

## Not here

Name and purpose edits do not clear the test. The type of an email cannot change after it is made. No email is sent by any call on these two pages except through SendActions.
