import os
import shutil
import uuid

import pytest

import handler
from beat import synth
from conftest import FakeOpener, FakeStore, public_resolver

URL = "https://video.xx.fbcdn.net/a/b.mp4?sig=1"
needs_ffmpeg = pytest.mark.skipif(
    not (shutil.which(os.environ.get("FFMPEG_BIN", "ffmpeg")) or os.path.exists(os.environ.get("FFMPEG_BIN", ""))),
    reason="no ffmpeg",
)


def ev(**kw):
    e = {"audio_id": "123456789", "download_url": URL, "job_id": str(uuid.uuid4())}
    e.update(kw)
    return e


@needs_ffmpeg
def test_success_writes_row_and_deletes_audio(tmp_path, wav_bytes):
    y, _ = synth.click_track(120, 30)
    store = FakeStore()
    out = handler.run(ev(), store=store, opener=FakeOpener(wav_bytes(y)), resolver=public_resolver,
                      tmp_dir=str(tmp_path), second=lambda y, sr: 60.0)
    assert out["status"] == "ready"
    assert len(store.ready) == 1 and store.ready[0][0] == "123456789"
    assert store.ready[0][2]["schema"] == "beat-grid/1" and not store.failed
    assert store.ready[0][2]["second_finder"]["status"] == "pending"  # first grid saved before torch runs
    sf = store.updates[0][2]["second_finder"]
    assert sf["bpm"] == 60.0 and sf["agree"] is True and sf["status"] == "ok"  # 120 and 60 are one octave apart: they agree
    assert os.listdir(tmp_path) == []  # audio file is gone


@needs_ffmpeg
def test_second_finder_crash_keeps_the_grid(tmp_path, wav_bytes):
    y, _ = synth.click_track(120, 30)
    store = FakeStore()

    def boom(y, sr):
        raise RuntimeError("model missing")

    out = handler.run(ev(), store=store, opener=FakeOpener(wav_bytes(y)), resolver=public_resolver,
                      tmp_dir=str(tmp_path), second=boom)
    assert out["status"] == "ready"
    assert store.ready[0][2]["bpm"]  # the first finder's grid was saved
    sf = store.updates[0][2]["second_finder"]
    assert sf["bpm"] is None and sf["agree"] is None and sf["status"] == "failed"


@needs_ffmpeg
def test_grid_is_saved_before_the_second_finder_starts(tmp_path, wav_bytes):
    """Regression: a cold torch start ran past the 120 s timeout and nothing was saved, so the portal waited for ever."""
    y, _ = synth.click_track(120, 30)
    store = FakeStore()
    seen = []

    def slow(y, sr):
        seen.append(len(store.ready))  # rows already written when torch starts
        raise TimeoutError("simulated: torch never finishes")

    handler.run(ev(), store=store, opener=FakeOpener(wav_bytes(y)), resolver=public_resolver, tmp_dir=str(tmp_path), second=slow)
    assert seen == [1]


@needs_ffmpeg
def test_undecodable_file_marks_failed_and_deletes_audio(tmp_path):
    store = FakeStore()
    out = handler.run(ev(), store=store, opener=FakeOpener(b"not audio at all" * 100), resolver=public_resolver,
                      tmp_dir=str(tmp_path))
    assert out["status"] == "failed" and store.failed[0][2] == "audio decode failed"
    assert os.listdir(tmp_path) == []


def test_crash_after_download_still_deletes_audio(tmp_path):
    def boom(*a, **k):
        raise RuntimeError("kaboom")

    store = FakeStore()
    with pytest.raises(RuntimeError):
        handler.run(ev(), store=store, opener=FakeOpener(b"abc"), resolver=public_resolver, decode=boom,
                    tmp_dir=str(tmp_path))
    assert store.failed[0][2] == "analysis failed"  # generic text, no internals stored
    assert os.listdir(tmp_path) == []


def test_silence_marks_failed_no_stable_beat(tmp_path):
    import numpy as np

    store = FakeStore()
    out = handler.run(ev(), store=store, opener=FakeOpener(b"abc"), resolver=public_resolver,
                      decode=lambda *a: np.zeros(22050 * 20, dtype="float32"), tmp_dir=str(tmp_path))
    assert out["error"] == "no stable beat found" and store.failed
    assert os.listdir(tmp_path) == []


def test_ssrf_refused_before_any_request(tmp_path):
    store, op = FakeStore(), FakeOpener(b"abc")
    out = handler.run(ev(download_url="https://169.254.1.1/x"), store=store, opener=op, tmp_dir=str(tmp_path))
    assert out["status"] == "failed" and op.urls == [] and os.listdir(tmp_path) == []


def test_oversize_marks_failed(tmp_path, monkeypatch):
    monkeypatch.setattr(handler, "MAX_BYTES", 10)
    store = FakeStore()
    out = handler.run(ev(), store=store, opener=FakeOpener(b"x" * 11), resolver=public_resolver,
                      tmp_dir=str(tmp_path))
    assert out["error"] == "preview file too large" and os.listdir(tmp_path) == []


@pytest.mark.parametrize("bad", [{"audio_id": "12a"}, {"audio_id": ""}, {"job_id": "nope"}])
def test_bad_event_rejected(bad, tmp_path):
    with pytest.raises(ValueError):
        handler.run(ev(**bad), store=FakeStore(), tmp_dir=str(tmp_path))


def test_superseded_job_reports_not_written(tmp_path):
    import numpy as np

    y, _ = synth.click_track(120, 20)
    store = FakeStore(accept=False)
    out = handler.run(ev(), store=store, opener=FakeOpener(b"abc"), resolver=public_resolver,
                      decode=lambda *a: y, tmp_dir=str(tmp_path))
    assert out["status"] == "ready" and out["written"] is False


def test_sql_is_guarded_by_job_id_and_pending():
    from beat import store

    assert "job_id=%s" in store.READY_SQL and "status='pending'" in store.READY_SQL
    assert "job_id=%s" in store.FAILED_SQL and "status='pending'" in store.FAILED_SQL
    assert "INSERT" not in store.READY_SQL and "DELETE" not in store.READY_SQL
