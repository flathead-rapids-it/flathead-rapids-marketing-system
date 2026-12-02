# Upload B: mass-upload portal changes (audit items 2-9)

Branch `feat/mass-upload` (from origin/main cfe3e94). Only `apps/upload-portal` plus this file. No AWS, DB or service change.

## Changes

| Audit # | What | Where |
|---|---|---|
| 2 | Pool of 3. `SessionManager.reserve()` is synchronous: it counts the slot before the sign call, and all files share one create-session promise. 429 `TOO_MANY_FILES` (or 401/403/410) opens a new session (up to 2 times per attempt). Any other 429 is retried with backoff and jitter. | `lib/engine.ts`, `lib/sessions.ts` |
| 3 | Sticky overall bar: "142 of 500 files, 3.1 GB of 8.4 GB". Per-file bars only for active files. State flush at 4 per second. Rows are `memo`. | `components/OverallProgress.tsx`, `FileRow.tsx`, `useUploads.ts` |
| 4 | Speed and time left from a 25 s rolling window of bytes put on the wire. "calculating…" for the first 10 s. "about 12 min left". | `lib/eta.ts` |
| 5 | 3 automatic retries (2 s, 4 s, 8 s, jittered, capped 30 s) for network, timeout and 5xx. The wait ends early on the `online` event. Signed URL is reused for put retries (under 10 min old); a failed `complete` retries alone. `xhr.timeout` = size / 50 KB/s, between 2 min and 2 h, plus a 60 s no-progress watchdog. JSON calls time out at 30 s. Retry all failed button (summary). | `lib/retry.ts`, `lib/api.ts` |
| 6 | Screen wake lock while busy, re-requested on `visibilitychange`. Silent if unsupported or denied. Banner "Keep this page open and your screen on until it says Done." | `components/useWakeLock.ts` |
| 7 | Summary when the queue ends: sent, failed (names, reasons, Retry all failed), skipped (type, size, duplicate). Send more clears finished items. | `components/Summary.tsx` |
| 8 | Previews only for the first 30 files, downscaled to 112 px (data URL). Others get icons. List shows active files plus the last 50 finished; the rest are counted ("N waiting", "N earlier files not shown"). | `lib/preview.ts`, `Uploader.tsx` |
| 9 | Duplicate skip by name+size+lastModified in localStorage (3000 newest keys). Also skips the same file twice in one pick. "Send anyway" on the row and in the summary. | `lib/dupes.ts` |

Accessibility: a separate `aria-live="polite"` text updates every 5 s; bars have `role="progressbar"`; `motion-reduce:transition-none`; all buttons `min-h-12` (48 px).

Files: `lib/{engine,sessions,retry,eta,dupes,preview}.ts` are new; `lib/api.ts` (timeouts, byte-based progress), `components/Uploader.tsx` (rewritten) changed. `putToStorage` now reports `(loaded, total)` instead of a fraction.

## Tests

`test/mass-upload.test.ts` (14 tests): pool never exceeds 3 and 45 files make 3 sessions with at most 20 each; one shared create call; TOO_MANY_FILES opens a new session while a gateway 429 backs off in the same session; retry classes and delays; no retry on 400; engine recovers from two dropped puts; ETA warm-up, window and wording; duplicate store, skip, send anyway, same-file-twice.

Run: `tsc --noEmit` clean, `jest` 82 passed (all 5 suites), `next build` OK.

## Not verified

- No browser or phone test. Wake lock on iOS Safari, `createImageBitmap` resize, localStorage in private mode, and the sticky bar on a phone are untested. UI components have no automated test.
- No upload against a real API or S3. The stall watchdog and `xhr.timeout` are untested.
- Screen-reader behaviour not tested.
- The server still counts a retried file as another `uploaded_files` row (audit noted); a retry after a failed sign can use up a slot, so a session may fill below 20 real files.
- Downstream limits (Guard with HEIC/video/over 15 MB, Rekognition 5/s) are not touched; that is change #1.
- Not covered: `File` handles are lost on page close; only duplicate skip helps after a crash.
