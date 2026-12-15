# Email: Templates (PR 7 of the Email redesign)

Portal files: `apps/marketing-portal/components/mail/TemplatesPage.tsx` (library, and `LayoutsPage`), `MessageEdit.tsx`, `TemplateEdit.tsx`; `lib/mail-routes/templates.ts`; `lib/mail-api-templates.ts`. No service change. Nothing here sends mail.

## Words

- **Template**: a saved message (subject, preview line, words for each slot) on a layout. In the service it is a `content`.
- **Layout**: the MJML shell. The word stays only under Advanced (admin).

## Routes

| Address | What | Address state |
|---|---|---|
| `/mail/templates/` | Library | `tab=mine\|starters`, `q`, `archived=1`, `page`, `new=1`, `start=starter:<key>\|layout:<id>` |
| `/mail/templates/design/?id=` | Template editor (message ID) | `id`, `layout`, `size=phone\|desktop`, `preview=1` (phone full screen preview) |
| `/mail/templates/layout/?id=` | Layout editor (layout ID, admin, advanced) | `id`, `size` |
| `/mail/templates/layouts/` | Layouts list and "Add a layout" (advanced) | `archived=1` |
| `/mail/messages/edit/` | Stub to `/mail/templates/design/` | keeps `id`, `layout`, `size` |
| `/mail/templates/edit/` | Stub to `/mail/templates/layout/` | keeps `id`, `size` |
| `/mail/templates/?view=layouts` | Moves to `/mail/templates/layouts/` (keeps `archived`) | |
| `/mail/templates/?view=messages` | Same page, `view` removed. `&layout=<id>` opens New template with that layout | |
| `/mail/templates/?view=<other>` | Stays, shows "This link could not be matched" | |

## Library

- Mine = `GET /contents` (200 newest, not archived; "Show archived" adds them). Search by name and paging (24 a page) run in the browser.
- Card: name, version, edited, ID chip. **Use this template** (left), Edit, More (Duplicate, Archive or Restore). A template with no saved version, or an archived one, shows a line instead of Use.
- Use goes to `EMAIL_NEW` with the template. While `EMAIL_NEW` is the old wizard the parameter is `content`; after PR 6 it is `template` (`templateUseHref`).
- Thumbnails: one `POST /templates/preview` per card (after `GET /contents/:id` for the saved version), only when the card scrolls into view, four at a time, and only from 768 px up. Not on a phone.
- Starting points: the layout starters of the service (`GET /template-starters`), marketing ones only. A guaranteed layout must be approved by an admin before a message can use it, so those stay under Advanced: layouts.
- New template (`?new=1`): name, start from. A starter makes a layout, a template and an empty first version. A layout that exists makes the template and an empty first version. A retry after a failed step reuses what was made.
- Duplicate copies the newest version into a new template named "Copy of ...", then opens it.

## Editor

- Words form, sticky preview on desktop, **Preview** button (full screen) on a phone. Footer: Save on the right, "Use in a new email" on the left (disabled with unsaved changes).
- Save makes a new immutable version. The Versions panel lists every version with an ID chip and "Put in the form".
- Advanced: layout (admin): change the layout the template sits on. It takes effect on save.

## Not in this PR

- No "used in N emails" (no service route).
- No ready-written starter messages (new seed content, later).
