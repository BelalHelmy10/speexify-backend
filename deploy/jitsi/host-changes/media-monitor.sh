#!/bin/bash
# Prepare locally with node rtcstats-collector/build-config.mjs > media-config.js
# and copy the generated file alongside the deployment directory.
source "$(dirname "$0")/common.sh"
base="$(dirname "$0")/../rtcstats-collector/custom-config.js"
target="$JITSI/.jitsi-meet-cfg/web/custom-config.js"
candidate="${MEDIA_CONFIG:-$(dirname "$0")/../media-config.js}"
[ -f "$target" ] || die "existing custom config is missing"
if [ "$MODE" != rollback ]; then
  [ -s "$candidate" ] && grep -q 'speexify-quality' "$candidate" || die "build media-config.js before deployment"
  head -c "$(wc -c < "$base")" "$candidate" | cmp -s "$base" - || die "collector base differs"
  if cmp -s "$candidate" "$target"; then say "Monitor already installed"; exit 0; fi
  cmp -s "$base" "$target" || die "custom config changed on host, merge and retest first"
fi
if [ "$MODE" = check ]; then say "Live conferences: $(live_conferences)"; exit 0; fi
require_no_live_call
if [ "$MODE" = apply ]; then
  new_backup media-monitor "$target"
  source_file="$candidate"
else
  BACKUP="$(latest_backup media-monitor)"
  source_file="$BACKUP$target"
  [ -s "$source_file" ] || die "missing backup"
fi
temporary="$(mktemp "$target.XXXXXX")"
trap 'rm -f "$temporary"' EXIT
cp -p "$target" "$temporary"
cat "$source_file" > "$temporary"
require_no_live_call
mv "$temporary" "$target"
docker restart jitsi-web-1
sleep "$PAUSE"
if [ "$MODE" = apply ]; then
  docker exec jitsi-web-1 grep -q 'speexify-quality' /config/config.js || die "monitor absent from generated config, roll back"
fi
