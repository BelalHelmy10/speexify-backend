# Shared by the scripts in this folder; not run by itself.
# Every script: "check" (the default) only reads, "apply" makes the change,
# "rollback" restores the backup that "apply" made.
set -euo pipefail

# Only the practice run (test.sh) sets these.
JITSI="${JITSI:-/opt/jitsi}"
PAUSE="${PAUSE:-8}"
MODE="${1:-check}"

say() { printf '%s\n' "$*"; }
die() { printf 'Stopped: %s\n' "$*" >&2; exit 1; }

case "$MODE" in check|apply|rollback) ;; *) die "use check, apply or rollback" ;; esac

# Unknown counts as live: a failed check must never allow a change.
live_conferences() {
  docker exec jitsi-jicofo-1 bash -c 'exec 3<>/dev/tcp/127.0.0.1/8888; printf "GET /stats HTTP/1.0\r\n\r\n" >&3; cat <&3' 2>/dev/null \
    | tail -1 | grep -oE '"conferences":[0-9]+' | cut -d: -f2 || true
}

require_no_live_call() {
  local count
  count="$(live_conferences)"
  [ "$count" = "0" ] || die "live conferences: ${count:-unknown}. Try again when no lesson is running."
}

# set_env KEY VALUE: changes or adds one line in the Jitsi .env, keeping mode 600.
set_env() {
  python3 - "$JITSI/.env" "$1" "$2" <<'PY'
import os, re, sys
path, key, value = sys.argv[1:]
text = open(path).read()
line = f"{key}={value}"
pattern = re.compile(rf"(?m)^{re.escape(key)}=.*$")
text = pattern.sub(lambda _: line, text) if pattern.search(text) else text.rstrip("\n") + f"\n{line}\n"
temporary = path + ".new"
with open(os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w") as handle:
    handle.write(text)
os.replace(temporary, path)
PY
}

get_env() { grep -E "^$1=" "$JITSI/.env" | tail -1 | cut -d= -f2- || true; }

# new_backup NAME FILE...: copies the files and remembers where, for rollback.
new_backup() {
  local name="$1"; shift
  BACKUP="$JITSI/$name-backup-$(date +%Y%m%d-%H%M%S)"
  install -d -m 700 "$BACKUP"
  local file
  for file in "$@"; do
    [ -e "$file" ] || continue
    mkdir -p "$BACKUP$(dirname "$file")"
    cp -p "$file" "$BACKUP$file"
  done
  say "Backup: $BACKUP"
}

# Always assign the result to a variable first. Used inside another command,
# a missing backup would stop only the inner shell and the command would run.
latest_backup() {
  local found
  found="$(find "$JITSI" -maxdepth 1 -type d -name "$1-backup-*" | sort | tail -1)"
  [ -n "$found" ] || die "no $1 backup to restore"
  printf '%s' "$found"
}

recreate() { (cd "$JITSI" && docker compose up -d --no-deps --pull never --force-recreate "$@"); }

# For information only, so an empty list is not a failure.
show_containers() { docker ps --format '{{.Names}}\t{{.Image}}\t{{.Status}}' | grep '^jitsi-' || true; }
