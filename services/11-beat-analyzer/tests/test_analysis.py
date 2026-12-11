import base64

import numpy as np
import pytest

from beat import analysis, synth
from conftest import true_error_ms


@pytest.mark.parametrize("bpm", [80, 100, 128, 140])
def test_click_track_error_targets(bpm):
    y, truth = synth.click_track(bpm, 60)
    g = analysis.analyze(y, audio_id="1")
    err = true_error_ms(g["beats_ms"], truth)
    assert abs(g["bpm"] - bpm) < 1.0
    assert np.median(err) <= 15  # design 1.6 synthetic target
    assert np.percentile(err, 95) <= 30
    assert len(g["beats_ms"]) >= len(truth) - 2
    assert g["confidence"]["label"] in ("good", "ok")


def test_drum_loop_downbeats_and_phase():
    y, beats, downs = synth.drum_loop(120, 60)
    g = analysis.analyze(y)
    got = np.array(g["beats_ms"])[g["downbeats"]]
    err = true_error_ms(got, downs[:10])
    assert np.median(err) <= 30
    assert g["downbeat_phase"] == 0
    assert g["confidence"]["downbeat"] > 0.3


def test_build_then_drop_found_within_one_bar():
    y, _, drop_ms = synth.build_then_drop(128, 90)
    g = analysis.analyze(y)
    drops = [d for d in g["drops"] if d["kind"] == "drop"]
    assert drops and min(abs(d["t_ms"] - drop_ms) for d in drops) <= 60000 / 128 * 4


def test_silent_intro_has_no_beats_before_first_click():
    y, truth = synth.silent_intro_click(120, 40, silence_s=4.0)
    g = analysis.analyze(y)
    after = [b for b in g["beats_ms"] if b > 3800]
    assert np.median(true_error_ms(after, truth[:20])) <= 15


def test_white_noise_is_low_confidence():
    g = analysis.analyze(synth.white_noise(30))
    assert g["confidence"]["label"] == "low"


def test_tempo_change_is_not_good():
    g = analysis.analyze(synth.tempo_change())
    assert g["confidence"]["label"] != "good"


def test_mood_features_present_and_in_range():
    y, _ = synth.click_track(128, 40)
    g = analysis.analyze(y)
    mf = g["mood_features"]
    assert g["analyzer_version"] == 2
    assert set(mf) == {"energy_mean", "energy_p90", "low_band_share", "onset_density"}
    assert 0 <= mf["energy_mean"] <= mf["energy_p90"] <= 100
    assert 0 <= mf["low_band_share"] <= 100 and mf["onset_density"] > 0


def test_mood_features_loudness_is_absolute():
    y, _ = synth.click_track(120, 30)
    loud = analysis.analyze(y)["mood_features"]["energy_mean"]
    quiet = analysis.analyze(y * 0.05)["mood_features"]["energy_mean"]
    assert quiet < loud


def test_silence_raises_plain_error():
    with pytest.raises(analysis.AnalysisError, match="no stable beat found"):
        analysis.analyze(np.zeros(22050 * 20, dtype=np.float32))


def test_too_short_raises():
    with pytest.raises(analysis.AnalysisError):
        analysis.analyze(np.ones(1000, dtype=np.float32))


def test_only_first_120_s_and_schema_shape():
    y, _ = synth.click_track(100, 150)
    g = analysis.analyze(y, audio_id="42", duration_ms=150000)
    assert g["schema"] == "beat-grid/1" and g["audio_id"] == "42"
    assert g["analyzed_to_ms"] == 120000 and g["duration_ms"] == 150000
    assert max(g["beats_ms"]) <= 120000
    n = len(g["beats_ms"])
    assert len(g["strength"]) == n and len(g["energy_per_beat"]) == n
    assert all(0 <= s <= 100 for s in g["strength"]) and all(0 <= e <= 100 for e in g["energy_per_beat"])
    assert g["downbeats"] == sorted(g["downbeats"]) and g["downbeats"][-1] < n
    assert {a["relation"] for a in g["bpm_alternates"]} == {"double", "half"}
    assert len(base64.b64decode(g["wave"]["peak_b64"])) == 120000 // 20
    assert len(base64.b64decode(g["wave"]["low_b64"])) == 120000 // 20
    assert g["sections"][0]["start_ms"] == 0
    c = g["confidence"]
    assert c["label"] == ("good" if c["overall"] >= 0.8 else "ok" if c["overall"] >= 0.55 else "low")
    import json

    assert len(json.dumps(g)) < 60_000
