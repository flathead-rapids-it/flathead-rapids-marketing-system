"""Second, independent tempo finder: Beat This! (Foscarin, Schlueter, Widmer, ISMIR 2024).

A neural beat tracker. It shares no signal path with the librosa onset tracker in analysis.py, so when the two
agree the number is much less likely to be a shared mistake. Code and weights are MIT licensed
(https://github.com/CPJKU/beat_this, License section). The weights ("final0") are downloaded at image build
time (see Dockerfile) and read from TORCH_HOME at run time: nothing is fetched while the Lambda runs.
Only a BPM comes out of it. The beat times are not stored.
"""
from __future__ import annotations

import os

import numpy as np

SECOND_FINDER = "beat_this/final0"
AGREE_TOLERANCE = 0.03  # 3 percent
FOLD_LO, FOLD_HI = 80.0, 160.0

_model = None


def fold_bpm(bpm: float, lo: float = FOLD_LO, hi: float = FOLD_HI) -> float:
    """Halve or double until the tempo is inside one octave, lo to hi. Same rule as workingBpm in reel-plan."""
    if not bpm or bpm <= 0:
        return bpm
    b = float(bpm)
    while b > hi:
        b /= 2
    while b < lo:
        b *= 2
    return round(b, 2)


def agree(a: float | None, b: float | None, tol: float = AGREE_TOLERANCE) -> bool | None:
    """True when the two tempos match within tol after octave folding (x2, x1, x0.5). None when one is missing."""
    if not a or not b or a <= 0 or b <= 0:
        return None
    fa, fb = fold_bpm(a), fold_bpm(b)
    # 160 and 80 are the same octave edge: compare against the neighbour octaves too.
    return any(abs(fa * f - fb) / fb <= tol for f in (0.5, 1.0, 2.0))


def bpm_from_beats(beats_s: np.ndarray) -> float | None:
    """Median inter-beat interval of the tracker's beat times, as BPM. None when there are too few beats."""
    beats_s = np.asarray(beats_s, dtype=float)
    if len(beats_s) < 8:
        return None
    gap = float(np.median(np.diff(beats_s)))
    return round(60.0 / gap, 2) if gap > 0 else None


def _load():
    global _model
    if _model is None:
        import torch

        torch.set_num_threads(int(os.environ.get("BEAT_TORCH_THREADS", "2")))
        from beat_this.inference import Audio2Beats

        _model = Audio2Beats(checkpoint_path="final0", device="cpu", dbn=False)
    return _model


def second_bpm(y: np.ndarray, sr: int) -> float | None:
    """BPM from Beat This! for mono float samples. Raises on a model or install problem; the caller decides."""
    beats, _downbeats = _load()(np.asarray(y, dtype=np.float32), sr)
    return bpm_from_beats(np.asarray(beats))
