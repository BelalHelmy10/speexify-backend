#!/bin/bash
# Installs mod_speexify_access, so a learner the teacher removed cannot
# return with the video token they already have (see ../access-control).
# Run it from a copy of deploy/jitsi on the host. Restarts Prosody, Jicofo and
# the web container.
source "$(dirname "$0")/common.sh"
SOURCE="$(cd "$(dirname "$0")/../access-control" && pwd)"
PLUGIN="$JITSI/.jitsi-meet-cfg/prosody/prosody-plugins-custom/mod_speexify_access.lua"
NGINX="$JITSI/.jitsi-meet-cfg/web/nginx-custom/access.conf"
URL=https://meet.speexify.com/speexify-access/remove

modules="$(get_env XMPP_MUC_MODULES)"
say "Room modules: ${modules:-none}"
say "Plugin installed: $([ -e "$PLUGIN" ] && echo yes || echo no)"
say "Route installed: $([ -e "$NGINX" ] && echo yes || echo no)"
docker exec -i jitsi-prosody-1 luac5.4 -p - < "$SOURCE/mod_speexify_access.lua" || die "the plugin has a syntax error"
# Installed and working, an unsigned request is answered with 401.
say "Unsigned request answered with: $(curl -s -o /dev/null -w '%{http_code}' -X POST "$URL") (401 when working)"
[ "$MODE" = check ] && { say "Live conferences: $(live_conferences)"; exit 0; }

require_no_live_call
if [ "$MODE" = apply ]; then
  # Any route already in place is backed up, then replaced.
  new_backup access-control "$JITSI/.env" "$PLUGIN" "$NGINX"
  install -m 644 "$SOURCE/mod_speexify_access.lua" "$PLUGIN"
  install -m 644 "$SOURCE/nginx-access.conf" "$NGINX"
  case ",$modules," in
    *,speexify_access,*) ;;
    *) set_env XMPP_MUC_MODULES "${modules:+$modules,}speexify_access" ;;
  esac
else
  BACKUP="$(latest_backup access-control)"
  [ -s "$BACKUP$JITSI/.env" ] || die "the backup has no Jitsi settings"
  # Only this one setting goes back, so later changes to others are kept.
  set_env XMPP_MUC_MODULES "$(grep -E '^XMPP_MUC_MODULES=' "$BACKUP$JITSI/.env" | tail -1 | cut -d= -f2-)"
  for file in "$PLUGIN" "$NGINX"; do
    if [ -e "$BACKUP$file" ]; then cp -p "$BACKUP$file" "$file"; else rm -f "$file"; fi
  done
fi
recreate prosody
sleep "$PAUSE"
recreate jicofo web
sleep "$PAUSE"
show_containers
docker exec jitsi-web-1 nginx -t -c /config/nginx/nginx.conf || true
docker logs --since 1m jitsi-prosody-1 2>&1 | grep -E "speexify_(access|token_moderator)" | tail -5 || true
code="$(curl -s -o /dev/null -w '%{http_code}' -X POST "$URL")"
say "Unsigned request answered with: $code"
if [ "$MODE" = apply ] && [ "$code" != 401 ]; then
  die "the module is not answering. Run this script again with rollback, and do not set JITSI_ACCESS_URL."
fi
