# Upload site: staff sign-in moved to the bottom

- "Sign in with Microsoft" existed on the upload site (`components/AccountBar.tsx`). It was rendered at the top of `Uploader`.
- Now `AccountBar` renders in `app/page.tsx` after the uploader and before the footer, as a `<section>` headed "Flathead Rapids employees and board members".
- Sign-in, sign-out and return handling are untouched (same `useAuth` calls). Button keeps `min-h-12` (48 px). Section has `pb-[env(safe-area-inset-bottom)]`.
- "Who is sending?" is unchanged and paints at once. The section sits below it, so it cannot shift it.
- Test: `apps/upload-portal/test/staff-signin.test.ts`. All 124 upload-portal tests pass.
- Not tested: 320/375/430 px in a browser, real phones, a real Microsoft sign-in. Layout is plain flex with no fixed widths.
- Side effect: when signed in, "Signed in as ..." is now at the bottom too.
