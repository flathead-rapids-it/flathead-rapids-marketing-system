# Tempo accuracy on public audio with a known BPM (2026-12-11)

No Meta audio, no person tapping. Regenerate with `python accuracy_public.py DIR pick.json` (see the script header).

**Data.** Freesound Loop Dataset (Ramires et al., ISMIR 2020, [zenodo.org/records/3967852](https://zenodo.org/records/3967852)).
Dataset and annotations are CC BY 4.0. Each loop has its own licence. I used only loops under CC0 (48) and CC BY 3.0 (58) and
dropped CC BY-NC (8) and Sampling+ (5), so 106 loops. Truth: the BPM two annotators gave (within 1 percent), "defined tempo",
4/4, "well cut". Random pick, seed 7. Loops are repeated to 30 s. The audio was read from the remote zip with range requests
and deleted after the run. Truth BPM: min 60, median 120, max 250.

**What this does not cover.** Loops are short, electronic and drum-heavy. They are not full songs with vocals and tempo drift,
and not Meta's catalog. Treat the numbers as a floor check of the method, not as the accuracy on Meta tracks.

**Finders.** First: librosa onset tracker (analysis.py). Second: Beat This! `final0` (MIT code and weights, ISMIR 2024), beat times to
median inter-beat BPM (second.py). "Agree": within 3 percent after folding both into 80-160 (x2, x1, x0.5).

## Results (106 loops)

| Measure | First (librosa) | Second (Beat This!) |
|---|---|---|
| Within 3% of truth | 69 (65.1%) | 68 (64.2%) |
| Octave error (exactly double or half) | 7 (6.6%) | 16 (15.1%) |
| Within 3% or octave error | 76 (71.7%) | 84 (79.2%) |
| Wrong by x1.5 or x0.67 | 7 | 3 |
| Other | 23 | 15 |
| No number | 0 | 4 (fewer than 8 beats) |

| Group | Count | The shown number (first finder, folded) is within 3% of the folded truth |
|---|---|---|
| Finders agree | 71 (67%) | 67 (94.4%) |
| Finders disagree | 31 (29%) | range covers the truth: 26 (83.9%) |
| No second number | 4 | n/a |
| All | 106 | 75 (70.8%) from the single number alone |

With a second number (102 loops), the shown number or range covers the truth for 93 (91.2%): 67 agree plus 26 covered ranges.

Reading it: when the two finders agree, the number is right 94 percent of the time, against 71 percent for all loops. Disagreement
is the useful signal. Octave errors no longer matter for the cut rate, because the planner folds the BPM into 80-160.

**The old half/double flag** (librosa tempogram, threshold 0.85) fired on 56 of 106 loops (53%) and caught 2 of 7 octave errors. Over
the 119 loops before the licence filter, no threshold from 0.85 to 1.5 caught more than 3 of 9 octave errors, and 1.2 fires on 8%.
The flag was set to 1.2 so it stops flooding rows. It is only the fallback for rows without a second number.

**Time.** On an x86 desktop, one thread: librosa 0.6 s, Beat This! 6.0 s for a 30 s clip. Not measured on Lambda arm64.

## Mood rule without BPM (spread only, not accuracy)

Mood now uses loudness and note density only (hype: onsets >= 4.5/s and p90 loudness >= 80; upbeat: mean loudness >= 60; steady: >= 45; else calm).
On the 10 Meta tracks of the earlier check (numbers only, no audio kept): 2 hype, 5 upbeat, 3 steady, 0 calm.
No person has judged these moods. The thresholds were set to avoid one mood for nearly all tracks (the old thresholds with the BPM test removed gave 6 hype of 10),
so they are fitted to a spread, not to correct answers. `MOOD_RULE_CHECKED` stays false.
