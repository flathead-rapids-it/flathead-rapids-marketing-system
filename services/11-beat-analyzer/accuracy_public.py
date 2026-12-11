"""Tempo accuracy of both finders on public audio with a known BPM. No Meta audio, nobody taps anything.

Data: Freesound Loop Dataset (Ramires et al., ISMIR 2020, https://zenodo.org/records/3967852). Dataset and annotations
are CC BY 4.0, every loop has its own Creative Commons licence (see metadata.json in the zip). Truth = BPM that two
annotators gave (within 1 percent), defined tempo, 4/4, well cut. Loops are short, so each is repeated to about 30 s
(a well-cut loop repeats without a seam).

Usage: python accuracy_public.py DIR_WITH_WAVS pick.json [out.json]
  pick.json maps freesound id -> true BPM. Delete the downloaded audio when done.
"""
from __future__ import annotations

import json
import os
import sys
import time

import numpy as np

from beat import analysis, second

TARGET_S = 30.0


def tile(y: np.ndarray, sr: int) -> np.ndarray:
    n = int(np.ceil(TARGET_S * sr / max(len(y), 1)))
    return np.tile(y, n)[: int(TARGET_S * sr)]


def octave_relation(found: float | None, truth: float, tol: float = 0.03) -> str:
    if not found:
        return "none"
    for name, f in (("exact", 1.0), ("double", 2.0), ("half", 0.5), ("x1.5", 1.5), ("x0.67", 2 / 3)):
        if abs(found * f - truth) / truth <= tol:
            return name
    return "other"


def main(argv: list[str]) -> int:
    import librosa

    d, pick_path = argv[1], argv[2]
    out = argv[3] if len(argv) > 3 else "accuracy_public.json"
    pick = json.load(open(pick_path))
    rows = []
    for sid, truth in pick.items():
        cand = [f for f in os.listdir(d) if f.startswith(f"{sid}_") or f.startswith(f"{sid}.")]
        if not cand:
            continue
        y, sr = librosa.load(os.path.join(d, cand[0]), sr=analysis.SR, mono=True)
        y = tile(y, sr)
        t0 = time.time()
        try:
            g = analysis.analyze(y, sr, audio_id=sid)
            first, risk = g["bpm"], g["confidence"]["half_double_risk"]
        except analysis.AnalysisError:
            first, risk = None, None
        t1 = time.time()
        try:
            sec = second.second_bpm(y, sr)
        except Exception as e:  # report, do not hide
            print("second finder error", sid, e)
            sec = None
        t2 = time.time()
        rows.append({"id": sid, "truth": truth, "first": first, "second": sec, "risk": risk,
                     "agree": second.agree(first, sec), "t_first": round(t1 - t0, 2), "t_second": round(t2 - t1, 2)})
        print(rows[-1], flush=True)
    json.dump(rows, open(out, "w"), indent=1)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
