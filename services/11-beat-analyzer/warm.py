"""Build-time numba pre-warm. Runs the exact calls the handler uses on a 20 s synthetic track.

Dockerfile: NUMBA_CACHE_DIR=/opt/numba-cache NUMBA_CPU_NAME=generic python warm.py
Prints the elapsed time for the first (compiling) and second (cached) run.
"""
import time

from beat import analysis, synth


def main() -> None:
    y, _, _ = synth.drum_loop(120, 20)
    for label in ("first", "second"):
        t = time.time()
        g = analysis.analyze(y, audio_id="0")
        print(f"warm {label}: {time.time() - t:.1f}s bpm={g['bpm']}")


if __name__ == "__main__":
    main()
