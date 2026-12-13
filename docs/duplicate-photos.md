# Duplicate photos

Goal: the same picture is not in the Library twice, and when it comes in at two qualities the better one is shown. Nothing is ever deleted for a duplicate.

## How it works
| Step | Where | What |
|---|---|---|
| Exact copy at upload | Media Ingest `POST /uploads/:id/files/:fileId/complete` | The server reads the photo from S3 and computes SHA-256. Same bytes as an active Library photo or one waiting in Moderation: no event, no new asset, the uploader sees "already have it" (`already_have: true`). Same bytes as a file that was rejected automatically (no person reviewed it): no event, and the uploader is told it was turned down before (`rejected_before: true`). A rejection by a person never blocks a later upload. The Library photo id is never sent to the uploader. A photo deleted from the Library does not match. |
| Hash kept | Guard, Catalog | `moderation_results.content_sha256` for every upload including auto-rejected ones. `media_assets.content_sha256` for every new Library photo. |
| Same picture, other size or quality | Asset Studio, after picker features (`src/dup.ts`, rules in `src/dup-cluster.ts`) | A new photo is compared with the visible Library: hash distance 12 or less, shape within 2%, then 64x64 grey difference 7 or less. Evidence: `.review/duplicate-images-eval.md`. |
| Which copy stays | `pickKeeper` | More pixels, bigger file, less compressed, still has date taken, uploaded first, smaller id. |
| What happens to the other copy | table `asset_dup_links` | One row, state `hidden`. The file, tags, consent links and Reel references stay. It leaves the Library list, search, collection counts, stats total and the Reel picker pool. It still opens by id. |
| Undo | Library, photo panel, Duplicates card | `POST /catalog/v1/assets/:id/duplicates/undo` sets `undone`. The system never hides it again. `hide-again` puts it back. Both write a history row. |
| Existing photos | `scripts/backfill-duplicates.mjs` | Dry run by default. `--apply` needs `--confirm N` (the number the dry run reports) and `--log`. `--revert <log>` brings the whole run back. |

## Not done on purpose
- Tags, collection membership and consent links are not copied from the hidden copy to the kept photo.
- Videos (up to 2 GB) are not hashed at upload. Email and SMS files are hashed by the guard, so a copy can still reach Moderation.
- Crops, filters and collages are not matched.
- The loser file is never purged automatically. Purging is a separate owner decision.
