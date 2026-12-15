# Email settings (`/mail/settings/`)

Owner: PR 9 of the Email redesign. Files: `apps/marketing-portal/components/mail/MailSettings.tsx`, `LiveCheck.tsx`, `lib/mail-routes/settings.ts`.

Address: `?tab=senders|sending|club|admin` (no `tab` means Senders). An unknown tab shows a "could not find" panel. A click on a tab pushes the address, scrolls the panel into view and moves focus to it.

| Tab | Shows | Who can change |
|---|---|---|
| Senders | From and reply-to addresses, kind, switched-off flag, a copyable Sender ID. No link to the shared mailbox. | Nobody here (an admin does it in the service). |
| Sending | The sending card (mode as text, kill switch), then the send rate and daily limit. | Anyone can stop all sending. Only an admin allows it again. Mode, rate and limit are text. |
| Club | Time zone. | An admin. Save sits at the right end of a sticky footer above the phone tab bar. |
| Admin tools | One-line roles table. For an admin: links to the live check and the layouts. | Admin sees the links. |

Rules kept: the portal never changes the sending mode (a test checks the page has no control for it). The live check page still needs an admin and a click on **Run live check**. Tests never run it against a real service.
