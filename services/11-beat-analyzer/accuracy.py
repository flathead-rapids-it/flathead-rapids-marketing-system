"""Accuracy and timing report on synthetic fixtures. Prints markdown (docs/accuracy.md).

Run:  python accuracy.py            (set ANALYZER_BIAS_MS check with --raw to see the uncorrected bias)
Real tracks are never used or committed.
"""
import sys
import time

import numpy as np

from beat import analysis, synth


def err(detected, truth):
    d = np.asarray(detected, float)
    return np.array([np.min(np.abs(d - t)) for t in truth])


def signed(detected, truth):
    d = np.asarray(detected, float)
    return np.array([d[np.argmin(np.abs(d - t))] - t for t in truth])


def main() -> None:
    raw = "--raw" in sys.argv
    if raw:
        analysis.ANALYZER_BIAS_MS = 0.0
    print(f"bias applied: {analysis.ANALYZER_BIAS_MS} ms\n")
    print("| fixture | bpm found | beats found/true | median ms | p95 ms | signed median ms | confidence | seconds |")
    print("|---|---|---|---|---|---|---|---|")
    rows = [(f"click {b} BPM, 120 s", b, *synth.click_track(b, 120)) for b in (80, 100, 128, 140)]
    for b, s in ((100, 31), (120, 32)):
        y, beats, _ = synth.drum_loop(b, 120, seed=s)
        rows.append((f"drum loop {b} BPM, 120 s", b, y, beats))
    y, beats, _ = synth.build_then_drop(128, 120)
    rows.append(("build then drop 128 BPM", 128, y, beats))
    y, truth = synth.silent_intro_click(120, 120)
    rows.append(("4 s silent intro, 120 BPM", 120, y, truth))
    for name, bpm, y, truth in rows:
        t = time.time()
        g = analysis.analyze(y)
        dt = time.time() - t
        e, se = err(g["beats_ms"], truth), signed(g["beats_ms"], truth)
        c = g["confidence"]
        print(f"| {name} | {g['bpm']} ({bpm}) | {len(g['beats_ms'])}/{len(truth)} | {np.median(e):.1f} | "
              f"{np.percentile(e, 95):.1f} | {np.median(se):+.1f} | {c['label']} {c['overall']} | {dt:.1f} |")
    for name, y in (("white noise 30 s", synth.white_noise(30)), ("tempo change 100->140", synth.tempo_change())):
        g = analysis.analyze(y)
        c = g["confidence"]
        print(f"| {name} | {g['bpm']} | n/a | n/a | n/a | n/a | {c['label']} {c['overall']} | n/a |")


if __name__ == "__main__":
    main()
