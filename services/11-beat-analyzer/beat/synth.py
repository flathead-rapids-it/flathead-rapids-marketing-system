"""Synthetic audio with known beat times. Used by warm.py, tests and the accuracy report.

Everything is seeded, so the same call gives the same samples. No real music is used.
"""
from __future__ import annotations

import numpy as np

SR = 22050


def _click(sr: int, f0: float, ms: float, amp: float) -> np.ndarray:
    n = int(sr * ms / 1000)
    t = np.arange(n) / sr
    return amp * np.sin(2 * np.pi * f0 * t) * np.exp(-t * 60.0)


def _kick(sr: int, amp: float) -> np.ndarray:
    n = int(sr * 0.18)
    t = np.arange(n) / sr
    f = 50 + 110 * np.exp(-t * 28)
    body = np.sin(2 * np.pi * np.cumsum(f) / sr) * np.exp(-t * 18)
    snap = np.sin(2 * np.pi * 1800 * t) * np.exp(-t * 200) * 0.6  # attack transient, like a real kick
    return amp * (body + snap)


def _noise_hit(sr: int, ms: float, amp: float, rng: np.random.Generator) -> np.ndarray:
    n = int(sr * ms / 1000)
    t = np.arange(n) / sr
    return amp * rng.standard_normal(n) * np.exp(-t * 90.0)


def _put(y: np.ndarray, hit: np.ndarray, at_s: float, sr: int) -> None:
    i = int(round(at_s * sr))
    if i < 0 or i >= len(y):
        return
    j = min(len(y), i + len(hit))
    y[i:j] += hit[: j - i]


def click_track(bpm: float, seconds: float, sr: int = SR, start_s: float = 0.5):
    """A click on every beat. Returns (samples, true beat times in ms)."""
    y = np.zeros(int(seconds * sr), dtype=np.float32)
    step = 60.0 / bpm
    times = np.arange(start_s, seconds - 0.1, step)
    hit = _click(sr, 1500, 25, 0.9)
    for t in times:
        _put(y, hit, float(t), sr)
    return y, (times * 1000.0)


def drum_loop(bpm: float, seconds: float, sr: int = SR, start_s: float = 0.5, seed: int = 1,
              kick_amp: float = 0.9, bars_loud_from_s: float = 0.0):
    """4/4 loop: accented kick on beat 1 of each bar, soft kicks on 2-4, hats on offbeats.

    Returns (samples, beat times ms, downbeat times ms).
    """
    rng = np.random.default_rng(seed)
    y = np.zeros(int(seconds * sr), dtype=np.float32)
    step = 60.0 / bpm
    beats, downs = [], []
    k = 0
    t = start_s
    while t < seconds - 0.3:
        on_bar = (k % 4 == 0)
        if t >= bars_loud_from_s:
            _put(y, _kick(sr, kick_amp if on_bar else kick_amp * 0.45), t, sr)
        _put(y, _noise_hit(sr, 40, 0.04, rng), t + step / 2, sr)
        beats.append(t * 1000.0)
        if on_bar:
            downs.append(t * 1000.0)
        t += step
        k += 1
    return y, np.array(beats), np.array(downs)


def build_then_drop(bpm: float, seconds: float, sr: int = SR, seed: int = 2):
    """Quiet hats for 16 bars with a rising noise riser, then a full kick pattern (the drop).

    Returns (samples, beat times ms, drop time ms).
    """
    rng = np.random.default_rng(seed)
    step = 60.0 / bpm
    bar = 4 * step
    start = 0.5
    drop_s = start + 16 * bar
    y = np.zeros(int(seconds * sr), dtype=np.float32)
    beats = []
    k = 0
    t = start
    while t < seconds - 0.3:
        beats.append(t * 1000.0)
        if t >= drop_s:
            _put(y, _kick(sr, 0.95 if k % 4 == 0 else 0.6), t, sr)
        else:
            _put(y, _kick(sr, 0.3), t, sr)
        _put(y, _noise_hit(sr, 40, 0.03, rng), t + step / 2, sr)
        t += step
        k += 1
    return y, np.array(beats), drop_s * 1000.0


def silent_intro_click(bpm: float, seconds: float, silence_s: float = 4.0, sr: int = SR):
    return click_track(bpm, seconds, sr, start_s=silence_s)


def tempo_change(seconds: float = 40.0, bpm_a: float = 100.0, bpm_b: float = 140.0, sr: int = SR):
    """Negative case: tempo jumps half way."""
    half = seconds / 2
    a, _ = click_track(bpm_a, half, sr)
    b, _ = click_track(bpm_b, half, sr, start_s=0.2)
    return np.concatenate([a, b])


def white_noise(seconds: float, sr: int = SR, seed: int = 3):
    rng = np.random.default_rng(seed)
    return (0.3 * rng.standard_normal(int(seconds * sr))).astype(np.float32)


def write_wav(path: str, y: np.ndarray, sr: int = SR) -> None:
    import soundfile as sf

    sf.write(path, y, sr, subtype="PCM_16")
