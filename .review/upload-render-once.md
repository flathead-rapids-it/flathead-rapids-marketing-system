# Upload page: "Who is sending?" renders with the page

Cause: `IdentityGate` returned a small "Loading…" line until the `verify/options` call finished (`if (!loaded) return`). The form appeared only after that call, so it showed up after the rest of the page and pushed content down.

Fix (`apps/upload-portal/components/IdentityGate.tsx`):
- The form section (already `min-h-[22rem]`) renders on first paint. It is in the server HTML (`.next/server/app/index.html` contains "Who is sending?").
- Until options arrive the title reads "Who is sending?" (required). "(optional for now)" shows only once the server said a code is not required.
- Fail closed unchanged: `onChange` still fires only after options load, so uploading stays off until then. Load failure still shows the "Try again" card.
- After 3 s without options, a spinner line "Still checking the sign-in settings…" shows.

Test: `test/identity-gate.test.ts` new case (source checks, same style as the file). 122 jest tests pass, `tsc --noEmit` clean, `next build` ok.

Not tested: headless Chrome at 320/375/430 px (no browser harness here, and the live API is needed for the post-load state), real phones, a saved-identity first paint (the bar replaces the form after the storage read, which can shift layout for returning users).
