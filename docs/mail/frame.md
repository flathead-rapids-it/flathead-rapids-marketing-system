# Email and People: the shared frame (PR 1)

Every Email page (`/mail/...`) and every People page (`/people/...`) is drawn by `PeoplePage` (`apps/marketing-portal/components/people/parts.tsx`), inside `Shell`. `PeoplePage` reads the path and adds one sticky block above the title:

- `/mail/...`: the Email tabs (Overview, Emails, Templates, Reports, Settings) and the sending bar (mode, emails going out, Stop all sending).
- `/people/...`: the People tabs (People, Teams, Seasons, Groups, Import, Opted out).
- Any other path: nothing.

There is no `app/mail/layout.tsx`: a layout would sit outside `Shell` and could not call `useApi()`. Every `page.tsx` keeps its own `<Shell>`; a test (`test/mail-frame.test.ts`) checks that.

## Route constants

`lib/mail-routes/` has one file per area. Each starts with the PR that owns it. Every link in the Email and People areas should come from here. A PR that moves a page flips only the constants in its own file, in the same PR that creates the page. `tabs.ts` builds both tab strips from the constants. A test checks that every constant is a page that exists, so a tab cannot lead to a 404. `EMAIL_EDIT` is `null` until PR 6.

A ratchet in `test/mail-frame.test.ts` (`LEGACY`) lists the files that still hard-code a `/mail/` or `/people/` link. The owner PR of a file replaces its links with constants and removes the file from the list. A new file may not add one.

## Stubs for moved pages

When a page moves, its old folder stays as `<Shell><RouteStub spec={...} what="..." /></Shell>`. `lib/mail-routes/stub.ts` (`stubTarget`) maps only the values it knows. For a value it does not know the stub stays and says "This link could not be matched". Stubs stay for at least one release.

## Shared parts (`components/mail/parts.tsx`)

- `BusyButton`: disabled and `aria-busy` at once, a spinner after 300 ms, "Still working..." after 3 s (`aria-live`). While the spinner shows, the label is hidden but keeps its width (with `busyLabel` the spinner shows that text). `className` styles the button. `wrapperClassName` styles the wrapper span (`w-full`, `ml-auto`, `flex-1`); with `w-full` the button fills it.
- `Confirm`: asks once, scrolls into view, Back on the left and the action on the right. `ButtonRow` gives the same fixed places to any modal. Contract: if `onYes` throws, the question stays open and nothing is rethrown, so the caller shows the error (an inline alert). If `onYes` returns, the question closes. `sheet` shows the question as a fixed panel (bottom of the screen on a phone, max 80% of its height; bottom right from `md`), and the trigger stays where it is. The sending bar uses it, so a sticky frame does not grow.
- The sending bar keeps the last good answer when a check fails and says "(could not refresh)". Stop all sending shows even before the first answer or when it never comes.

`SendingCard` moved to `components/mail/StatusBar.tsx`. `MailSettings.tsx` re-exports it until PR 9.
