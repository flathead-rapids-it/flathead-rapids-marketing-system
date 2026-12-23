# Face scanning: the owner decision and the backfill

Without the AWS AI services opt-out, AWS may use face images sent to Rekognition to improve Rekognition. The owner decided not to set the opt-out. This is a recorded decision, not a setting we can check in AWS.

## The gate

A real backfill run (`--apply`) is refused until the owner decision `accept` is recorded in the database (`face_flags`, key `owner_decision`). The row keeps the name and the date. With no decision, or the decision `optout`, the gate stays closed. A dry run and `--status` work without it.

Record it (from the owner's terminal, signed in to AWS; this only writes one row and scans nothing):

```
node scripts/backfill-faces.mjs --dsql <endpoint> --library <bucket> --collection <id> --record-decision accept --by "Your Name"
```

`--record-decision optout --by "Your Name"` records that the owner will opt out; the gate stays closed. Recording again replaces the earlier decision (name and date update).

## Other safeguards (unchanged)

Staff only. Delete by person. Monthly spend cap and a per-run `--budget`. Dry run is the default. Videos are off until `face_flags.video_enabled = 'true'`. Scanning can be switched off with `face_flags.scan_enabled = 'false'`.
