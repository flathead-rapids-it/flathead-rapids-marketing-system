"""Audio samples in, beat-grid/1 dict out. Pure function, no I/O.

Times are integer milliseconds in preview-file time. See .review/reels-beat-design.md 1.2 and 1.5.
All tunables are proposals; the accuracy report (docs/accuracy.md) says what was measured.
"""
from __future__ import annotations

import base64
from datetime import datetime, timezone

import librosa
import numpy as np
import scipy.signal

SR = 22050
HOP = 256
MAX_ANALYZE_S = 120.0
ANALYZER_VERSION = 3  # 3: handler adds second_finder (Beat This!); 2: adds mood_features
# Constant offset librosa's tracker has from the true onset, measured on the synthetic clicks
# (docs/accuracy.md) and subtracted from every beat. Re-measure when the tracker or HOP changes.
ANALYZER_BIAS_MS = 14.0
WAVE_HOP_MS = 20


class AnalysisError(Exception):
    """A known, plain-text failure. The message is stored in audio_beat_grids.error."""


def _b64(a: np.ndarray) -> str:
    return base64.b64encode(a.astype(np.uint8).tobytes()).decode("ascii")


def _refine(env: np.ndarray, frame: int) -> float:
    """Move a beat frame to the local onset peak (+-2 frames), interpolate to sub-frame."""
    lo, hi = max(0, frame - 2), min(len(env) - 1, frame + 2)
    p = lo + int(np.argmax(env[lo : hi + 1]))
    if 0 < p < len(env) - 1:
        a, b, c = env[p - 1], env[p], env[p + 1]
        d = a - 2 * b + c
        if d != 0:
            return p + 0.5 * (a - c) / d
    return float(p)


def _stable_start(beats_ms: np.ndarray, median_gap: float) -> int:
    gaps = np.diff(beats_ms)
    ok = np.abs(gaps - median_gap) <= 0.08 * median_gap
    for i in range(len(ok) - 2):
        if ok[i : i + 3].all():
            return i
    return 0


def _tempo_scores(env: np.ndarray, sr: int, bpm: float) -> dict[str, float]:
    tg = librosa.feature.tempogram(onset_envelope=env, sr=sr, hop_length=HOP, win_length=384)
    freqs = librosa.tempo_frequencies(tg.shape[0], sr=sr, hop_length=HOP)
    prof = tg.mean(axis=1)

    def at(b: float) -> float:
        if b < 30 or b > 300:
            return 0.0
        return float(prof[int(np.argmin(np.abs(freqs[1:] - b))) + 1])

    return {"best": at(bpm), "double": at(bpm * 2), "half": at(bpm / 2)}


def analyze(y: np.ndarray, sr: int = SR, audio_id: str = "", duration_ms: int | None = None) -> dict:
    y = np.asarray(y, dtype=np.float32)
    y = y[: int(MAX_ANALYZE_S * sr)]
    analyzed_to_ms = int(len(y) / sr * 1000)
    if duration_ms is None:
        duration_ms = analyzed_to_ms
    if len(y) < sr * 4 or float(np.max(np.abs(y), initial=0.0)) < 1e-4:
        raise AnalysisError("no stable beat found")

    env = librosa.onset.onset_strength(y=y, sr=sr, hop_length=HOP)
    tempo, frames = librosa.beat.beat_track(onset_envelope=env, sr=sr, hop_length=HOP, units="frames", trim=False)
    bpm = float(np.atleast_1d(tempo)[0])
    if len(frames) < 8 or bpm <= 0:
        raise AnalysisError("no stable beat found")

    frame_ms = HOP / sr * 1000.0
    raw_ms = np.array([_refine(env, int(f)) * frame_ms for f in frames])  # for envelope lookups
    beats_ms = np.clip(raw_ms - ANALYZER_BIAS_MS, 0, None)  # reported times
    gaps = np.diff(beats_ms)
    median_gap = float(np.median(gaps))
    bpm = round(60000.0 / median_gap, 2)
    n = len(beats_ms)

    # strength
    p95 = float(np.percentile(env, 95)) or 1.0
    bf = np.clip(np.round(raw_ms / frame_ms).astype(int), 0, len(env) - 1)
    strength = np.clip(env[bf] / p95 * 100, 0, 100).round().astype(int)

    # low band energy and rms per frame
    S = np.abs(librosa.stft(y, n_fft=2048, hop_length=HOP))
    fr = librosa.fft_frequencies(sr=sr, n_fft=2048)
    low = S[fr < 150].sum(axis=0)
    rms = librosa.feature.rms(S=S, frame_length=2048)[0]
    m = min(len(env), len(low), len(rms))
    env_c, low, rms = env[:m], low[:m], rms[:m]

    def seg_mean(a: np.ndarray, i: int) -> float:
        a0 = int(round(raw_ms[i] / frame_ms))
        a1 = int(round(raw_ms[i + 1] / frame_ms)) if i + 1 < n else m
        a0, a1 = min(a0, m - 1), min(max(a1, a0 + 1), m)
        return float(a[a0:a1].mean())

    beat_low = np.array([seg_mean(low, i) for i in range(n)])
    beat_rms = np.array([seg_mean(rms, i) for i in range(n)])
    beat_env = env_c[np.minimum(bf, m - 1)]

    # downbeat phase (4/4)
    bpb = 4
    score_src = beat_env / (beat_env.mean() + 1e-9) + beat_low / (beat_low.mean() + 1e-9)
    phase_scores = np.array([score_src[p::bpb].mean() for p in range(bpb)])
    phase = int(np.argmax(phase_scores))
    others = np.delete(phase_scores, phase).mean()
    downbeat_conf = float(np.clip((phase_scores[phase] - others) / (phase_scores[phase] + 1e-9) * 2, 0, 1))
    downbeats = list(range(phase, n, bpb))

    # energy per beat (dB, scaled to the track's range)
    db = 20 * np.log10(beat_rms + 1e-6)
    rng_db = max(float(db.max() - db.min()), 1e-6)
    energy = np.clip((db - db.min()) / rng_db * 100, 0, 100).round().astype(int)

    # alternates
    sc = _tempo_scores(env, sr, bpm)
    best = max(sc["best"], 1e-9)
    alternates = [{"bpm": round(bpm * 2, 2), "relation": "double"}, {"bpm": round(bpm / 2, 2), "relation": "half"}]
    alternates = [a for a in alternates if 30 <= a["bpm"] <= 300]
    # shortcut: on 119 public loops with known BPM (docs/accuracy-public.md) this flag has no skill at any threshold:
    # at 0.85 it fired on 54 percent and caught 3 of 9 octave errors; at 1.2 it fires on 8 percent and catches 0 of 9.
    # 1.2 only stops it flooding rows. The real doubt signal is second_finder.agree (handler.py); this flag matters only for
    # rows written before analyzer version 3.
    half_double_risk = bool(max(sc["double"], sc["half"]) >= 1.2 * best)

    # confidence
    stability = float(np.mean(np.abs(gaps - median_gap) <= 0.08 * median_gap))
    align = float(np.clip((env_c[np.minimum(bf, m - 1)].mean() / (env_c.mean() + 1e-9)) / 4.0, 0, 1))
    stable_idx = _stable_start(beats_ms, median_gap)
    stable_mask = np.abs(gaps - median_gap) <= 0.08 * median_gap
    coverage = float(np.clip(gaps[stable_mask].sum() / max(analyzed_to_ms, 1), 0, 1))
    overall = 0.4 * stability + 0.3 * align + 0.2 * downbeat_conf + 0.1 * coverage
    label = "good" if overall >= 0.8 else "ok" if overall >= 0.55 else "low"

    sections = _sections(y, sr, raw_ms, beats_ms, downbeats, beat_rms, analyzed_to_ms)
    drops = _drops(beats_ms, downbeats, beat_low)

    mood_features = _mood_features(y, sr, env, rms, low, S)

    # wave (20 ms)
    wh = int(sr * WAVE_HOP_MS / 1000)
    nw = len(y) // wh
    blocks = np.abs(y[: nw * wh]).reshape(nw, wh).max(axis=1)
    sos = scipy.signal.butter(4, 150, btype="low", fs=sr, output="sos")
    lowy = scipy.signal.sosfilt(sos, y)
    lblocks = np.abs(lowy[: nw * wh]).reshape(nw, wh).max(axis=1)
    peak = np.clip(blocks / (blocks.max() + 1e-9) * 255, 0, 255).round()
    lowb = np.clip(lblocks / (lblocks.max() + 1e-9) * 255, 0, 255).round()

    return {
        "schema": "beat-grid/1",
        "status": "ready",
        "audio_id": audio_id,
        "analyzer_version": ANALYZER_VERSION,
        "duration_ms": int(duration_ms),
        "analyzed_to_ms": analyzed_to_ms,
        "bpm": bpm,
        "bpm_alternates": alternates,
        "beats_per_bar": bpb,
        "first_stable_beat_idx": int(stable_idx),
        "beats_ms": [int(round(b)) for b in beats_ms],
        "strength": [int(s) for s in strength],
        "energy_per_beat": [int(e) for e in energy],
        "downbeats": downbeats,
        "downbeat_phase": phase,
        "sections": sections,
        "drops": drops,
        "mood_features": mood_features,
        "wave": {"hop_ms": WAVE_HOP_MS, "peak_b64": _b64(peak), "low_b64": _b64(lowb)},
        "confidence": {
            "overall": round(overall, 3),
            "label": label,
            "tempo_stability": round(stability, 3),
            "beat_alignment": round(align, 3),
            "downbeat": round(downbeat_conf, 3),
            "coverage": round(coverage, 3),
            "half_double_risk": half_double_risk,
        },
        "analyzed_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    }


def _mood_features(y, sr, env, rms, low, S) -> dict:
    """Four scalars for the mood rule (reel-plan mood.ts). Whole preview, all 0-100 except onset_density.

    energy_* are ABSOLUTE loudness (dBFS mapped -60..0 to 0..100), not the per-track relative
    energy_per_beat, so a quiet track reads low. low_band_share is bass (<150 Hz) magnitude over
    total magnitude. onset_density is onset peaks per second.
    """
    db = 20 * np.log10(rms + 1e-6)
    level = np.clip((db + 60.0) / 60.0 * 100.0, 0, 100)
    total = float(S.sum()) or 1.0
    peaks = librosa.util.peak_pick(env, pre_max=3, post_max=3, pre_avg=10, post_avg=10, delta=0.3 * float(env.std()), wait=3)
    secs = max(len(y) / sr, 1.0)
    return {
        "energy_mean": int(round(float(level.mean()))),
        "energy_p90": int(round(float(np.percentile(level, 90)))),
        "low_band_share": int(round(min(float(low.sum()) / total, 1.0) * 100)),
        "onset_density": round(len(peaks) / secs, 2),
    }


def _sections(y, sr, raw_ms, beats_ms, downbeats, beat_rms, analyzed_to_ms) -> list[dict]:
    n = len(beats_ms)
    k = int(max(1, round(analyzed_to_ms / 1000 / 20)))
    if k < 2 or n < 16 or len(downbeats) < 2:
        return [{"start_ms": 0, "end_ms": analyzed_to_ms, "energy": "mid", "change_strength": 0}]
    mfcc = librosa.feature.mfcc(y=y, sr=sr, hop_length=HOP, n_mfcc=13)
    chroma = librosa.feature.chroma_stft(y=y, sr=sr, hop_length=HOP)
    feats = np.vstack([librosa.util.normalize(mfcc, axis=1), chroma])
    bf = np.clip(np.round(raw_ms / (HOP / sr * 1000.0)).astype(int), 0, feats.shape[1] - 1)
    sync = librosa.util.sync(feats, bf, aggregate=np.mean)  # (d, n+1) roughly
    try:
        bounds = librosa.segment.agglomerative(sync, min(k, sync.shape[1] - 1))
    except Exception:  # shortcut: clustering can fail on degenerate input; fall back to one section.
        return [{"start_ms": 0, "end_ms": analyzed_to_ms, "energy": "mid", "change_strength": 0}]
    down = np.array(downbeats)
    snapped = sorted({int(down[int(np.argmin(np.abs(down - min(b, n - 1))))]) for b in bounds if 0 < b < n})
    snapped = [b for b in snapped if b > 0]
    edges = [0] + snapped + [None]
    mean_rms = []
    secs = []
    for a, b in zip(edges[:-1], edges[1:]):
        b_i = n if b is None else b
        mean_rms.append(float(beat_rms[a:b_i].mean()) if b_i > a else 0.0)
        secs.append((a, b))
    lo_t, hi_t = np.percentile(mean_rms, [33, 66]) if len(mean_rms) > 2 else (min(mean_rms), max(mean_rms))
    out = []
    for i, (a, b) in enumerate(secs):
        start = 0 if a == 0 else int(round(beats_ms[a]))
        end = analyzed_to_ms if b is None else int(round(beats_ms[b]))
        e = mean_rms[i]
        energy = "low" if e <= lo_t else "high" if e >= hi_t else "mid"
        cs = 0
        if i > 0:
            prev = sync[:, secs[i - 1][0] : a].mean(axis=1) if a > secs[i - 1][0] else sync[:, a]
            cur = sync[:, a : (b if b else sync.shape[1])].mean(axis=1)
            cs = int(np.clip(np.linalg.norm(cur - prev) / (np.linalg.norm(prev) + 1e-9) * 100, 0, 100))
        out.append({"start_ms": start, "end_ms": end, "energy": energy, "change_strength": cs})
    return out


def _drops(beats_ms, downbeats, beat_low) -> list[dict]:
    """Bar-level low-band energy; a 4-bar window rising or falling by 4 dB or more is an event."""
    if len(downbeats) < 9:
        return []
    bar_e = []
    for d in downbeats:
        bar_e.append(float(beat_low[d : d + 4].mean()))
    bar_db = 20 * np.log10(np.array(bar_e) + 1e-6)
    events = []
    for k in range(4, len(bar_db) - 3):
        nxt = bar_db[k : k + 4].mean()
        prv = bar_db[k - 4 : k].mean()
        diff = nxt - prv
        if abs(diff) >= 4:
            events.append((k, "drop" if diff > 0 else "break", float(abs(diff))))
    # keep the strongest event inside any 4-bar neighbourhood
    kept: list[tuple[int, str, float]] = []
    for ev in sorted(events, key=lambda e: -e[2]):
        if all(abs(ev[0] - o[0]) >= 4 for o in kept):
            kept.append(ev)
    out = []
    for k, kind, mag in sorted(kept):
        beat_idx = downbeats[k]
        out.append({"t_ms": int(round(beats_ms[beat_idx])), "beat_idx": int(beat_idx), "kind": kind,
                    "strength": int(min(100, mag / 12 * 100))})
        if kind == "drop":
            j = k
            while j > 0 and bar_db[j] - bar_db[j - 1] >= 0.0 and k - j < 16:
                j -= 1
            if k - j >= 4:
                bi = downbeats[j]
                out.append({"t_ms": int(round(beats_ms[bi])), "beat_idx": int(bi), "kind": "build_start",
                            "strength": int(min(100, mag / 12 * 100))})
    return sorted(out, key=lambda d: d["t_ms"])
