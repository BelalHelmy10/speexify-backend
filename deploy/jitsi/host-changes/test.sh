#!/bin/bash
# Practice run for the scripts in this folder: temporary files and stand-ins
# for docker, systemctl, ss and curl. Touches nothing else. Run: bash test.sh
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/bin" "$work/jitsi/.jitsi-meet-cfg/prosody/prosody-plugins-custom" "$work/jitsi/.jitsi-meet-cfg/web/nginx-custom" "$work/etc"
export JITSI="$work/jitsi" CONF="$work/etc/turnserver.conf" PAUSE=0 CONFS_FILE="$work/confs" LOG="$work/calls" CODE_FILE="$work/code"
export PATH="$work/bin:$PATH"
echo 0 > "$CONFS_FILE"; echo 401 > "$CODE_FILE"; : > "$LOG"

cat > "$work/bin/docker" <<'S'
#!/bin/bash
echo "docker $*" >> "$LOG"
case "$1 ${2:-}" in
  "exec jitsi-jicofo-1") c="$(cat "$CONFS_FILE")"; [ "$c" = down ] && exit 1; printf 'x\n{"conferences":%s,"a":1}\n' "$c" ;;
  "exec -i") cat > /dev/null ;;
  "inspect -f") echo sha256:aaaabbbbccccdddd ;;
  "image inspect") echo sha256:aaaabbbbccccdddd ;;
esac
exit 0
S
printf '#!/bin/bash\necho "systemctl $*" >> "$LOG"\nexit 0\n' > "$work/bin/systemctl"
printf '#!/bin/bash\nexit 0\n' > "$work/bin/ss"
printf '#!/bin/bash\ncat "$CODE_FILE"\n' > "$work/bin/curl"
chmod +x "$work/bin/"*

reset_files() {
  rm -rf "$JITSI"/*-backup-*
  cp "$here/../rtcstats-collector/custom-config.js" "$JITSI/.jitsi-meet-cfg/web/custom-config.js"
  printf 'JWT_APP_SECRET=keep-me\nXMPP_MUC_MODULES=speexify_token_moderator\n' > "$JITSI/.env"
  printf 'min-port=49160\nmax-port=49260\nstatic-auth-secret=keep-me\nuser-quota=12\ntotal-quota=120\n' > "$CONF"
  rm -f "$JITSI/.jitsi-meet-cfg/prosody/prosody-plugins-custom/"* "$JITSI/.jitsi-meet-cfg/web/nginx-custom/"*
  echo 0 > "$CONFS_FILE"; echo 401 > "$CODE_FILE"; : > "$LOG"
}
snapshot() { (cd "$work" && find jitsi etc -type f -not -path '*-backup-*' -exec cksum {} + | sort); }
run() { bash "$here/$1.sh" "$2" > "$work/out" 2>&1; }
passed=0
check() { if eval "$2"; then passed=$((passed + 1)); echo "ok - $1"; else echo "FAILED - $1"; cat "$work/out"; exit 1; fi; }

export MEDIA_CONFIG="$work/media-config.js"
node "$here/../rtcstats-collector/build-config.mjs" > "$MEDIA_CONFIG" || exit 1
node --check "$MEDIA_CONFIG" || exit 1
for script in pin-images access-control relay-capacity media-monitor; do
  reset_files; before="$(snapshot)"
  check "$script: check changes nothing" "run $script check && [ \"\$(snapshot)\" = \"\$before\" ]"
  check "$script: rollback without a backup changes nothing" "! run $script rollback && [ \"\$(snapshot)\" = \"\$before\" ]"
  for state in 1 down; do
    echo "$state" > "$CONFS_FILE"; : > "$LOG"
    check "$script: apply refuses when live calls = $state" "! run $script apply && [ \"\$(snapshot)\" = \"\$before\" ] && ! grep -qE 'compose|docker tag|restart' \"\$LOG\""
  done
  reset_files
  check "$script: apply works" "run $script apply && [ \"\$(snapshot)\" != \"\$before\" ]"
  check "$script: the secret is kept" "grep -q keep-me \"\$JITSI/.env\" && grep -q keep-me \"\$CONF\""
  applied="$(snapshot)"
  check "$script: applying twice gives the same result" "run $script apply && [ \"\$(snapshot)\" = \"\$applied\" ]"
done

reset_files; before="$(snapshot)"; run media-monitor apply
check "monitor: restore previous config" 'run media-monitor rollback && [ "$(snapshot)" = "$before" ]'
echo "config.local = true" >> "$JITSI/.jitsi-meet-cfg/web/custom-config.js"
check "monitor: rejects changes outside the deployment" '! run media-monitor apply'
reset_files; run relay-capacity apply
check "relay: new limits" "grep -q '^max-port=50159' \"\$CONF\" && grep -q '^user-quota=60' \"\$CONF\" && grep -q '^total-quota=900' \"\$CONF\""
check "relay: rollback restores the file" "run relay-capacity rollback && grep -q '^max-port=49260' \"\$CONF\" && grep -q '^static-auth-secret=keep-me' \"\$CONF\""

reset_files; run access-control apply
check "access: keeps the moderator module and adds the new one" "grep -q '^XMPP_MUC_MODULES=speexify_token_moderator,speexify_access$' \"\$JITSI/.env\""
echo "LATER_SETTING=1" >> "$JITSI/.env"
check "access: rollback removes it and keeps later settings" "run access-control rollback && grep -q '^XMPP_MUC_MODULES=speexify_token_moderator$' \"\$JITSI/.env\" && grep -q LATER_SETTING \"\$JITSI/.env\" && [ ! -e \"\$JITSI/.jitsi-meet-cfg/web/nginx-custom/access.conf\" ]"
reset_files; echo 404 > "$CODE_FILE"
check "access: apply fails loudly if the module does not answer" "! run access-control apply && grep -q 'not answering' \"\$work/out\""

reset_files; run pin-images apply
check "images: pinned" "grep -q '^JITSI_IMAGE_VERSION=speexify-20251203$' \"\$JITSI/.env\""
check "images: rollback uses the same images under the old tag" "run pin-images rollback && grep -q '^JITSI_IMAGE_VERSION=unstable$' \"\$JITSI/.env\" && grep -q 'tag jitsi/jvb:speexify-20251203 jitsi/jvb:unstable' \"\$LOG\""
[ "$(stat -f %Lp "$JITSI/.env" 2>/dev/null || stat -c %a "$JITSI/.env")" = 600 ] && echo "ok - .env stays private" || { echo "FAILED - .env mode"; exit 1; }
echo "$((passed + 1)) checks passed"
