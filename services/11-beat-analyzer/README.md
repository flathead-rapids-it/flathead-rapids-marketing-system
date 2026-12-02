# 11-beat-analyzer

Container-image Lambda (Python 3.12, arm64). Fetches a Meta audio preview, finds beats with librosa, writes a `beat-grid/1` row to `audio_beat_grids`, deletes the audio. Design: `.review/reels-beat-design.md` section 1.

- Event: `{audio_id, download_url, job_id}` (async invoke from the Publisher, item B3).
- Env: `ALLOWED_HOST_SUFFIXES` (required, comma list; empty means every URL is refused), `MAX_DOWNLOAD_BYTES` (default 20 MB), `DSQL_ENDPOINT`/`DSQL_USER`/`AWS_REGION` or `DATABASE_URL`, `FFMPEG_BIN`.
- Needs table `audio_beat_grids` (design 6, migration 004, item B3). Not created here.
- Test: `pip install -r requirements-dev.txt && pytest`. Accuracy: `python accuracy.py`. Report: `docs/accuracy.md`.
- Image: `Dockerfile` (not built yet; B2 builds it in CI).
