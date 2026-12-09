#!/usr/bin/env bash
# Turn the "under construction" page on or off for one site. No code deploy needed.
#
#   scripts/maintenance.sh <upload|marketing|both> <on|off> [message] [eta]
#
# Needs AWS credentials for the portal account, plus these variables (same values as the
# GitHub environment variables): PORTAL_BUCKET, PORTAL_DISTRIBUTION_ID (upload site),
# MARKETING_PORTAL_BUCKET, MARKETING_PORTAL_DISTRIBUTION_ID (marketing portal).
# The switch is the file maintenance.json at the top of the site's bucket.
set -euo pipefail

site="${1:?site: upload | marketing | both}"
state="${2:?state: on | off}"
message="${3:-}"
eta="${4:-}"

case "$state" in on) is_on=true ;; off) is_on=false ;; *) echo "state must be on or off" >&2; exit 2 ;; esac

flip() {
  local bucket="$1" dist="$2" name="$3"
  [ -n "$bucket" ] && [ -n "$dist" ] || { echo "missing bucket or distribution for $name" >&2; exit 2; }
  local tmp; tmp="$(mktemp)"
  jq -n --argjson on "$is_on" --arg message "$message" --arg eta "$eta" \
    '{on: $on, message: $message, eta: $eta}' > "$tmp"
  # no-store: browsers and CloudFront should not keep an old answer.
  aws s3 cp "$tmp" "s3://$bucket/maintenance.json" \
    --content-type application/json --cache-control "no-store, max-age=0"
  aws cloudfront create-invalidation --distribution-id "$dist" --paths "/maintenance.json" >/dev/null
  rm -f "$tmp"
  echo "$name: maintenance mode is now $state"
}

if [ "$site" = upload ] || [ "$site" = both ]; then
  flip "${PORTAL_BUCKET:-}" "${PORTAL_DISTRIBUTION_ID:-}" upload
fi
if [ "$site" = marketing ] || [ "$site" = both ]; then
  flip "${MARKETING_PORTAL_BUCKET:-}" "${MARKETING_PORTAL_DISTRIBUTION_ID:-}" marketing
fi
if [ "$site" != upload ] && [ "$site" != marketing ] && [ "$site" != both ]; then
  echo "site must be upload, marketing or both" >&2; exit 2
fi
