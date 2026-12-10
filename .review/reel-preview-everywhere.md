# Reel preview everywhere in the Objective area

## Every place a Reel video is shown or played

| Place | File | Plays video? | Music? |
|---|---|---|---|
| Item page (Posts tab, ?item=) | components/objective/ReelSection.tsx -> SyncedPlayer | yes | yes (saved track + saved volume). Now Play waits ("Getting the music…") until the track link is loaded; before, Play could start a silent video. |
| Posts tab list rows | components/objective/ItemsTab.tsx | no (photo thumb or a ▶ mark) | n/a, row opens the item page |
| Approvals queue | components/objective/ApprovalQueue.tsx, app/approvals | no (a "Reel" tile) | n/a |
| Today / NextUp / JustPosted / NeedsYou | components/today/* | no | n/a |
| Calendar chips | components/calendar/Chip.tsx | no (text "Reel") | n/a |
| Bulk bar, history, thread, results | components/objective/* | no | n/a |
| Reel detail page (/reels/view) | components/ReelDetail.tsx | yes | yes: one-file preview if it exists, else SyncedPlayer with the track. Same wait fix. With no track it now plays with the video's own sound (was forced muted). |
| Campaign reel cards | components/CampaignReel.tsx | no video | n/a |
| Beat/slideshow builders | components/beat/*, SlideshowTimeline | builder previews, outside the Objective area, already play the song | yes |

## Whole portal (scope widened by the owner)
Searched app/, components/, lib/ for `<video`, `<audio`, `new Audio`, `reelViewUrl`, `reelPlayUrl`, `view-url`, `SyncedPlayer`, `ReelDetail`, `<Media`.

| Place | File | Finished Reel played? | Music? |
|---|---|---|---|
| Library grid, detail, bulk confirm | LibraryGrid, LibraryDetail, BulkConfirm via Media.tsx | no: these are uploaded photos and source clips, not Reel renders | n/a (own sound, a plain player) |
| Moderation queue | ModerationQueue.tsx via Media.tsx | no: uploaded media in review, not Reel renders | n/a |
| Reel media picker | ReelMediaPicker.tsx | poster images only | n/a |
| Trim, beat and slideshow builders | ReelTrim, ReelVideoStage, ReelStage, ReelPreviewPane, beat/* | source clips while building; the chosen song already plays with them | yes |
| Reels list/library, campaigns, posts list, history, Today, Calendar, Measure | PostHistory, PostLog, CampaignReel, today/*, calendar/*, measure/* | none play video (text, tiles or thumbs) | n/a |
| `api.reelPlayUrl` | lib/api.ts | unused anywhere | n/a |

So across the whole portal the only finished-Reel players are ReelSection (Objective item page) and ReelDetail (/reels/view), and both use the shared SyncedPlayer.

Result: only two places play a Reel video in the Objective area, and both use SyncedPlayer. No other place plays video, so there was nothing else to switch.

## What changed
- `lib/reelMusic.ts`: `musicLoading(audioId, previewUrl, gaveUp)`.
- `SyncedPlayer` got a `waiting` prop: Play is disabled and reads "Getting the music…" until the track link is here.
- ReelSection and ReelDetail pass it. ReelDetail also tracks a failed track read, so it never waits forever, and passes `ownSound` when there is no track.
- Test: `test/reelMusic.test.ts` (musicLoading). All 876 jest tests pass, tsc clean.

## If the owner still sees no music
- Item has no saved track while the Reel render has one: the page says "No music is saved" and plays the video alone. Posting would also carry no music. The "Use the render's music" button fixes it.
- Track link failed twice: one line says the preview is not available.
- Stale browser cache of the old page: hard refresh.

## Not baked into the MP4 (by design, not built)
Mixing a Meta library track into our own file is not covered by Meta's licence. Instagram adds the track when it posts. To bake it in we would need our own music file with rights (own or licensed), mixed in the render step.

## Not tested
No real browser run, no phone, no real Instagram. Tests are pure-function plus tsc. The disabled Play state was not seen on screen.
