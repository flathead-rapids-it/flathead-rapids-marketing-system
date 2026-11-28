# UI/UX Spec — Portal Surfaces

## Principle

Every portal surface that requires a user login must be fully functional on both desktop and mobile. "Responsive" is not enough — each surface must be designed with the primary device of its user in mind, then adapted for the other.

---

## Portal surfaces

There are three distinct portals in this system, each with a different primary user and device context.

| Portal | Primary user | Primary device | Secondary device |
|--------|-------------|----------------|-----------------|
| Upload Portal | Parents, fans, volunteers | Mobile (at the field) | Desktop |
| Admin & Marketing Portal | Marketing manager, admin | Desktop | Mobile |
| Moderation Queue | Marketing manager | Desktop | Mobile |

---

## 1. Upload Portal

**Who:** Any parent or fan wanting to send game/practice photos.
**Where they are:** Sideline, in the stands, right after a game.
**Primary device:** Phone.

### Mobile-first design requirements

- Full-screen upload experience; no sidebar, no nav clutter
- Large tap targets (min 48×48px) for file selection and submit
- Native camera access: "Take a photo" button opens device camera directly
- Native photo library picker: "Choose from library" opens device gallery
- Progress indicator that works on slow cell connections (upload progress bar, not just a spinner)
- Clear success state: photo thumbnail + "✓ Received — thank you!" confirmation
- No form fields required for anonymous upload; optional fields (event name) stay collapsed by default
- If the user wants to sign in (M365), the sign-in link is visible but secondary — not the first thing they see

### Desktop adaptation

- Drag-and-drop upload zone (large, prominent)
- Multi-file select
- Same minimal form fields; same optional event tagging

### Upload portal URL

`upload.flatheadrapids.com` (or a short URL for sharing in team chats and emails)

---

## 2. Admin & Marketing Portal

**Who:** Marketing manager creating campaigns, reviewing media, checking analytics.
**Where they are:** Office or home, with a full screen.
**Primary device:** Desktop / laptop.

### Desktop-first design requirements

- Sidebar navigation with sections: Library · Campaigns · Analytics · Moderation · Settings
- Media library: grid view (thumbnail cards) with filter panel on the left
- Campaign planner: multi-step form with side-by-side asset preview
- Analytics: data-dense dashboard; charts, tables, comparison views
- Asset Studio: split-pane layout (asset list left, preview + controls right)
- Keyboard shortcuts for common actions (approve, reject, next item)

### Mobile adaptation

**Marketing manager may need to approve a campaign or check analytics from their phone.**

- Bottom tab bar replaces sidebar on mobile (5 tabs max: Library · Campaigns · Analytics · Moderation · Settings)
- Media library: switches to single-column card list; tap to expand detail
- Campaign planner: multi-step wizard with one section per screen; progress indicator at top
- Analytics: summary cards stack vertically; charts collapse to key numbers with expand option
- Approval actions (approve / reject campaign) work from mobile — this is the most critical mobile flow for the marketing manager
- Asset Studio: view-only on mobile; variant creation redirects to desktop with a note ("Best done on desktop")

---

## 3. Moderation Queue

**Who:** Marketing manager or admin reviewing flagged anonymous uploads.
**Where they are:** At a desk.
**Primary device:** Desktop.

### Desktop-first design requirements

- Queue list on the left; media preview on the right (split pane)
- AI confidence scores displayed visually (color-coded bar or badge)
- Keyboard-driven: arrow keys to move between items; A to approve, R to reject
- Batch actions: select multiple + approve/reject all

### Mobile adaptation

- Full-screen item view; swipe left = reject, swipe right = approve (with confirm)
- AI scores shown as badge on the media card
- Useful for occasional review when away from desk; not the primary workflow

---

## Shared design requirements (all portals)

### Authentication

- M365 sign-in uses Microsoft's standard MSAL pop-up / redirect flow
- On mobile, MSAL redirect mode is used (pop-ups are unreliable on mobile browsers)
- After login, users are returned to the page they were trying to reach (not a generic home)
- Session persists across browser closes (refresh token); users should not need to sign in daily

### Performance

- First meaningful paint < 2s on a 4G connection
- Images loaded lazily; thumbnails served at display size (not full resolution) from CloudFront
- Video previews: poster frame only; full video loads on tap/click

### Accessibility

- WCAG 2.1 AA minimum
- All interactive elements keyboard-accessible
- Color is never the only signal (e.g., consent status uses icon + color + label)
- Focus states visible

### Branding

- Flathead Rapids colors, logo, and typeface throughout
- All portals share the same design system (Tailwind CSS + shadcn/ui component library)
- Dark mode support (follows device preference)

### Notifications (in-portal)

- Toast notifications for immediate feedback (upload complete, campaign approved)
- Notification bell in the nav for queued alerts (new uploads, pending approvals)
- On mobile: push notifications for high-priority events if the user grants permission (campaign approved, budget alert)

---

## Implementation notes

- Framework: **Next.js** with the App Router; each portal is a route group with its own layout
- Responsive breakpoints: mobile < 768px, tablet 768–1024px, desktop > 1024px
- Mobile upload uses the HTML `capture` attribute for camera access; no native app required
- MSAL for Next.js: `@azure/msal-browser` + `@azure/msal-react`
- Upload: TUS client (`tus-js-client`) with direct-to-S3 multipart; progress events feed the UI progress bar
- Hosting: AWS Amplify (auto-deploys from GitHub main branch) or Vercel
