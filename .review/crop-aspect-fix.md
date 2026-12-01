# Manual crop: aspect ratio fix

## Cause (found by code reading and a fuzz run; not reproduced in a browser)
1. Editor box ratio is correct. `lib/crop.ts` locks it in source pixels from the preset's output size (`aspectOf(width, height)`). 20,000 random drags per preset gave at most half-pixel rounding error. Overlay uses percent of the natural size, so no screen-pixel or object-fit skew.
2. The saved crop was shown in the wrong shape. `VariantThumb` (campaign detail, post history) used `aspect-square` + `object-cover`. A Story (9:16) or portrait image was cut to a square. This is the most likely thing the owner saw.
3. Studio accepted boxes up to 1% off the preset (plus an OR-style one-pixel escape). The render then used `fit: 'cover'`, which trims the difference silently. Studio never stretches, but it did not match the box exactly.

## Fix
- `apps/marketing-portal/components/VariantThumb.tsx`: `object-contain`, so the whole post image shows undistorted.
- `services/06-asset-studio/src/crop.ts` `validateRect`: the box must match the preset shape within 1 source pixel of rounding. Otherwise 400 (reject, no distortion). OpenAPI text updated.
- Editor logic unchanged (already locked).

## Tests
- Portal `test/crop.test.ts`: shape lock + inside-image for all 4 presets x 5 photo shapes across fullRect, resizeRect (4 corners), clampRect (wrong-shaped input corrected), move, nudge, scale, and a below-64 drag.
- Studio `test/crop.test.ts`: exact story accepted, 1 px rounding accepted, 0.4% skew and square-for-story refused, auto crops always pass. Route test: a 300x297 box returns 400.
- Results: Studio 35 pass, portal 94 pass, tsc clean.

## PR
See the PR number in the work report (branch `fix/crop-aspect`). Not merged, not deployed.

## How the owner checks it
- `npm run preview:marketing`, open http://localhost:3010.
- Campaign detail and post history: the Story image now shows whole (letterboxed), not a square cut.
- Crop editor: drag a corner on Story; the box keeps 9:16.
- Preview only shows portal changes. The stricter Studio check needs a deploy.
- Risk: old saved crops off by more than 1 px would now fail a re-save. Auto crops always pass.
