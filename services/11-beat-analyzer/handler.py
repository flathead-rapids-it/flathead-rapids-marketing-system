"""Lambda entry point `handler.handler`. Async invoke with {audio_id, download_url, job_id}.

Fetch to /tmp, decode, analyze, write the row, delete the file in `finally`.
No audio is written anywhere except /tmp, and only derived numbers reach the database.
"""
from __future__ import annotations

import logging
import os
import re
import shutil
import time
import uuid

# numba must see a writable cache dir BEFORE librosa is imported (the image filesystem is read-only).
_BAKED = os.environ.get("NUMBA_BAKED_CACHE", "/opt/numba-cache")
_CACHE = os.environ.setdefault("NUMBA_CACHE_DIR", "/tmp/numba-cache")
if os.path.isdir(_BAKED) and not os.path.isdir(_CACHE):
    try:
        shutil.copytree(_BAKED, _CACHE)
    except OSError:
        pass  # shortcut: a cache miss only costs a slower first run.

from beat import fetch  # noqa: E402
from beat.decode import DecodeError, decode_first_seconds  # noqa: E402
from beat.fetch import FetchError  # noqa: E402

log = logging.getLogger()
log.setLevel(logging.INFO)

AUDIO_ID_RE = re.compile(r"^[0-9]{1,32}$")
MAX_BYTES = int(os.environ.get("MAX_DOWNLOAD_BYTES", str(20 * 1024 * 1024)))
TMP_DIR = os.environ.get("BEAT_TMP_DIR", "/tmp")


def _allowed_hosts() -> list[str]:
    # No default: the real preview host was not recorded (design 1.4). B2 sets it from one fresh response.
    return [h.strip() for h in os.environ.get("ALLOWED_HOST_SUFFIXES", "").split(",") if h.strip()]


def _second_pending() -> dict:
    """Saved with the first finder's grid so the person never waits for torch. status: pending, then ok or failed."""
    from beat import second

    return {"name": second.SECOND_FINDER, "bpm": None, "agree": None, "status": "pending"}


def _second_finder(grid: dict, y, second_bpm) -> dict:
    """Run the independent finder. Any failure leaves the grid valid, with bpm null and agree null (never a guess)."""
    from beat import analysis, second

    name = second.SECOND_FINDER
    try:
        bpm = second_bpm(y, analysis.SR)
        status = "ok"
    except Exception:
        log.exception("second finder failed")
        bpm, status = None, "failed"
    return {"name": name, "bpm": bpm, "agree": second.agree(grid["bpm"], bpm), "status": status}


def run(event: dict, *, store, opener=None, resolver=None, decode=decode_first_seconds, tmp_dir: str | None = None,
        second=None) -> dict:
    if second is None:
        from beat.second import second_bpm as second  # imports torch only when the real finder runs
    audio_id = str(event.get("audio_id", ""))
    job_id = str(event.get("job_id", ""))
    url = event.get("download_url")
    if not AUDIO_ID_RE.match(audio_id):
        raise ValueError("bad audio_id")
    try:
        uuid.UUID(job_id)
    except ValueError:
        raise ValueError("bad job_id")

    from beat import analysis  # imported late, after the numba cache env is set

    path = os.path.join(tmp_dir or TMP_DIR, f"preview-{uuid.uuid4().hex}.bin")
    t0 = time.time()
    try:
        try:
            kw = {"resolver": resolver} if resolver else {}
            size = fetch.download(url, path, max_bytes=MAX_BYTES, allowed_suffixes=_allowed_hosts(),
                                  opener=opener, **kw)
            t_dl = time.time()
            y = decode(path, analysis.MAX_ANALYZE_S, analysis.SR)
            grid = analysis.analyze(y, analysis.SR, audio_id=audio_id)
            grid["second_finder"] = _second_pending()
        except (FetchError, DecodeError, analysis.AnalysisError) as e:
            store.mark_failed(audio_id, job_id, str(e))
            log.info("beat-analyze failed audio_id=%s reason=%s", audio_id, e)
            return {"status": "failed", "error": str(e)}
        except Exception:
            store.mark_failed(audio_id, job_id, "analysis failed")
            log.exception("beat-analyze crashed audio_id=%s", audio_id)
            raise
        # The first finder's grid is saved now: the portal reads it at once. Beat This! (torch, slow on a cold start) runs after.
        written = store.mark_ready(audio_id, job_id, grid)
        t1 = time.time()
        if written:
            grid["second_finder"] = _second_finder(grid, y, second)
            try:
                store.update_second(audio_id, job_id, grid)
            except Exception:
                log.exception("second finder result not saved audio_id=%s", audio_id)
        log.info("beat-analyze ok audio_id=%s bytes=%d download_s=%.1f first_s=%.1f total_s=%.1f written=%s second=%s",
                 audio_id, size, t_dl - t0, t1 - t0, time.time() - t0, written, grid["second_finder"].get("status"))
        return {"status": "ready", "analyzer_version": grid["analyzer_version"], "written": written,
                "seconds": round(t1 - t0, 2)}
    finally:
        try:
            os.remove(path)
        except FileNotFoundError:
            pass


def handler(event, context=None):
    from beat.store import PgStore

    return run(event, store=PgStore())
