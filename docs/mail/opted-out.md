# Opted out (under People)

Opted-out, bounced and blocked addresses used to sit under Email. They now belong to People, next to the people they affect.

| Page | Address | Component |
|---|---|---|
| List | `/people/opted-out/` | `components/people/OptedOutPage.tsx` |
| One address | `/people/opted-out/view/?id=<block id>` | `components/people/OptedOutView.tsx` |

- The links come from `lib/mail-routes/opted-out.ts` (`OPTED_OUT`, `OPTED_OUT_VIEW`, `suppressionHref`). The People tab "Opted out" and the command palette read the same constants.
- Old links still work. `/mail/suppressions/` and `/mail/suppressions/view/` are stub pages. They keep `q`, `scope`, `source`, `page` (list) and `id` (view) and send the person to the new page.
- The list keeps its search, the two filters and the page number in the address. Each row and the detail page show a copyable Block ID. An unknown id shows a "not found" panel.
- Words on screen: "Opted out", "Bounced", "Blocked".
- "Stop mail to this address" and "Lift this opt-out" use the shared `BusyButton` and `Confirm` from `components/mail/parts.tsx` (spinner after 300 ms, the question scrolls into view).
- The API did not change (`/mail/v1/suppressions`). Only an admin can lift an opt-out. A bounce or spam report cannot be lifted.
- The person page tab "Mail links" is now "Who gets email". "Email" would clash with the existing "Emails" tab (the person's addresses).
