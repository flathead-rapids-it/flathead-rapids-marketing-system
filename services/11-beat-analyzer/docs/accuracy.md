# Analyzer accuracy report (B1)

Measured on a Mac (Python 3.14, librosa 1.0.1, numba 0.68.1) with **synthetic audio only**. Regenerate with `python accuracy.py`.
Error = distance from each true beat to the nearest detected beat, in ms.

## Before the bias fix (`python accuracy.py --raw`)

The tracker places beats about 13 to 16 ms late (signed median +13.0 to +16.5 ms on every fixture). That is the constant `ANALYZER_BIAS_MS = 14.0` in `beat/analysis.py`.

## After the bias fix (as shipped)

| fixture | bpm found (true) | beats found/true | median ms | p95 ms | signed median ms | confidence |
|---|---|---|---|---|---|---|
| click 80 BPM, 120 s | 80.02 (80) | 160/160 | 1.0 | 2.0 | -1.0 | good 0.802 |
| click 100 BPM | 99.88 (100) | 200/200 | 1.0 | 2.0 | 0.0 | good 0.808 |
| click 128 BPM | 128.2 (128) | 255/255 | 1.0 | 2.5 | -0.8 | good 0.808 |
| click 140 BPM | 139.91 (140) | 279/279 | 1.1 | 2.3 | -0.6 | good 0.801 |
| drum loop 100 BPM | 99.86 (100) | 200/199 | 2.0 | 4.0 | +2.0 | good 0.939 |
| drum loop 120 BPM | 120.06 (120) | 240/239 | 2.0 | 4.0 | +2.0 | good 0.936 |
| build then drop 128 BPM | 128.31 (128) | 256/255 | 2.5 | 4.2 | +2.5 | good 0.873 |
| 4 s silent intro, 120 BPM | 120.05 (120) | 232/232 | 1.0 | 2.0 | 0.0 | ok 0.797 |
| white noise 30 s | 131.61 | n/a | n/a | n/a | n/a | **low** 0.475 |
| tempo change 100 to 140 | 142.81 | n/a | n/a | n/a | n/a | ok 0.744 (should be lower) |

Targets (design 1.6, synthetic): median at most 15 ms, p95 at most 30 ms. **Met**, with a wide margin.

## Read this before trusting the numbers

- The error is small because clicks and drum hits are clean, isolated onsets. Real music will be worse. The real-track targets (median 25 ms, p95 40 ms) are **not measured**: no real tracks were used and no hand labels exist.
- The 14 ms bias comes from synthetic hits. Real instruments with slower attacks may have a different bias. Re-measure on hand-labelled real tracks before relying on it.
- The tempo-change fixture scores `ok`, not `low`: each half is steady, so stability and coverage stay high. The confidence thresholds are still guesses (design 1.2).
- Downbeat phase was right on the drum loops (phase 0). Only 4/4 was tested. 3/4 is expected to fail.
- Drops: the build-then-drop fixture was found within one bar. Sections on synthetic audio come out as one section; section quality is untested.
- `librosa.beat.beat_track(trim=False)` is required. With the default `trim=True` a quiet intro was cut and the beat list began at the drop.

## Timing (Mac, not Lambda)

Numba cache dir `NUMBA_CPU_NAME=generic`, 120 s click track, fresh process each time:

| case | seconds |
|---|---|
| no numba cache (fresh dir) | 4.0 |
| with pre-warmed cache | 1.5 |
| import librosa and the analyzer | 0.4 |

The Lambda pass bar (first request under 8 s, warm under 3 s, arm64 2,048 MB) is **not measured**: no Docker or AWS was used. 

## Mood features (analyzer version 2)

`mood_features` = energy_mean, energy_p90 (absolute loudness, -60..0 dBFS mapped to 0..100), low_band_share (bass under 150 Hz, 0-100), onset_density (onsets per second). Checked on synthetic clicks only (range and loudness order). Whether they predict a mood on real tracks is **not measured**; the rule in `packages/reel-plan/src/mood.ts` stays "unchecked" until the 10-track check passes.
