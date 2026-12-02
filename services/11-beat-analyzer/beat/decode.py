"""Decode the first N seconds of a file to mono float32 with ffmpeg."""
from __future__ import annotations

import os
import subprocess

import numpy as np


class DecodeError(Exception):
    pass


def decode_first_seconds(path: str, seconds: float = 120.0, sr: int = 22050) -> np.ndarray:
    ffmpeg = os.environ.get("FFMPEG_BIN", "ffmpeg")
    cmd = [ffmpeg, "-v", "error", "-nostdin", "-t", str(seconds), "-i", path, "-vn", "-ac", "1",
           "-ar", str(sr), "-f", "f32le", "pipe:1"]
    try:
        r = subprocess.run(cmd, capture_output=True, timeout=60, check=False)
    except (OSError, subprocess.TimeoutExpired):
        raise DecodeError("audio decode failed")
    if r.returncode != 0 or len(r.stdout) < 4:
        raise DecodeError("audio decode failed")
    return np.frombuffer(r.stdout[: len(r.stdout) // 4 * 4], dtype="<f4").copy()
