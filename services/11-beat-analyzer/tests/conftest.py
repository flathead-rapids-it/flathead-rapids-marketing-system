import io
import os
import sys

import numpy as np
import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))
os.environ.setdefault("NUMBA_CACHE_DIR", "/tmp/numba-cache-tests")
os.environ["ALLOWED_HOST_SUFFIXES"] = "fbcdn.net"

try:  # a static ffmpeg for the decode step when the machine has none
    import imageio_ffmpeg

    os.environ.setdefault("FFMPEG_BIN", imageio_ffmpeg.get_ffmpeg_exe())
except Exception:  # pragma: no cover
    pass


def true_error_ms(detected, truth):
    """Absolute distance from each true beat to the nearest detected beat."""
    d = np.asarray(detected, dtype=float)
    return np.array([np.min(np.abs(d - t)) for t in truth])


class FakeResp(io.BytesIO):
    def __init__(self, data: bytes, status=200, content_length=True):
        super().__init__(data)
        self.status = status
        self.headers = {"Content-Length": str(len(data))} if content_length else {}


class FakeOpener:
    def __init__(self, data: bytes = b"", status=200, content_length=True, error=None):
        self.data, self.status, self.content_length, self.error = data, status, content_length, error
        self.urls = []

    def open(self, req, timeout=None):
        self.urls.append(req.full_url)
        if self.error:
            raise self.error
        return FakeResp(self.data, self.status, self.content_length)


class FakeStore:
    def __init__(self, accept=True):
        self.ready, self.failed, self.updates, self.accept = [], [], [], accept

    def mark_ready(self, audio_id, job_id, grid):
        import copy

        self.ready.append((audio_id, job_id, copy.deepcopy(grid)))  # what the database holds at that moment
        return self.accept

    def update_second(self, audio_id, job_id, grid):
        import copy

        self.updates.append((audio_id, job_id, copy.deepcopy(grid)))
        return self.accept

    def mark_failed(self, audio_id, job_id, error):
        self.failed.append((audio_id, job_id, error))
        return self.accept


def public_resolver(host, port, type=0):
    return [(2, 1, 6, "", ("93.184.216.34", 443))]


@pytest.fixture
def wav_bytes(tmp_path):
    from beat import synth

    def make(y):
        d = tmp_path.parent / (tmp_path.name + "_src")
        d.mkdir(exist_ok=True)
        p = d / "x.wav"
        synth.write_wav(str(p), y)
        return p.read_bytes()

    return make
