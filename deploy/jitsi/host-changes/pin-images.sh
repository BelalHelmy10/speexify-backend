#!/bin/bash
# Keeps the exact Jitsi images running today. They are tagged "unstable", so a
# single "docker compose pull" would replace all four with a much newer,
# incompatible version. This only names the images already on the host; it
# downloads nothing. It must restart all four containers once.
source "$(dirname "$0")/common.sh"
TAG=speexify-20251203
SERVICES="web prosody jicofo jvb"

say "Version setting: $(get_env JITSI_IMAGE_VERSION | grep . || echo 'not set (unstable)')"
for service in $SERVICES; do
  running="$(docker inspect -f '{{.Image}}' "jitsi-$service-1")"
  unstable="$(docker image inspect -f '{{.Id}}' "jitsi/$service:unstable" 2>/dev/null || echo missing)"
  say "$service: running ${running:7:12}, unstable ${unstable:7:12}"
  # A tag that already moved would pin the wrong image; use what is running.
  [ "$running" = "$unstable" ] || say "  note: the tag has moved; the running image will be used"
done
[ "$MODE" = check ] && { say "Live conferences: $(live_conferences)"; exit 0; }

require_no_live_call
if [ "$MODE" = apply ]; then
  new_backup pin-images "$JITSI/.env"
  for service in $SERVICES; do
    docker tag "$(docker inspect -f '{{.Image}}' "jitsi-$service-1")" "jitsi/$service:$TAG"
  done
  set_env JITSI_IMAGE_VERSION "$TAG"
else
  BACKUP="$(latest_backup pin-images)"
  # Back to the "unstable" tag, which must still be today's image.
  for service in $SERVICES; do
    docker tag "jitsi/$service:$TAG" "jitsi/$service:unstable"
  done
  previous="$(grep -E '^JITSI_IMAGE_VERSION=' "$BACKUP$JITSI/.env" | cut -d= -f2- || true)"
  set_env JITSI_IMAGE_VERSION "${previous:-unstable}"
fi
recreate prosody
sleep "$PAUSE"
recreate jicofo jvb web
sleep "$PAUSE"
show_containers
