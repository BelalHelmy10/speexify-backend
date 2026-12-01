#!/bin/bash
# Gives the relay more room: today every relayed connection on the server
# shares 101 ports. Restarts coturn, which drops calls being relayed. Nothing
# in the host's own firewall blocks the new ports, but a DigitalOcean cloud
# firewall would: check there first that UDP 49160-50159 is allowed.
source "$(dirname "$0")/common.sh"
CONF="${CONF:-/etc/turnserver.conf}"
MAX_PORT=50159        # 1,000 ports
USER_QUOTA=60
TOTAL_QUOTA=900       # below the number of ports, so a refusal is a clear one

grep -E '^(min-port|max-port|user-quota|total-quota)=' "$CONF"
say "Relay ports in use now: $(ss -Hlun | awk '{n=split($4,a,":"); if (a[n]>=49160 && a[n]<=50159) c++} END {print c+0}')"
taken="$(ss -Hlunp | awk '{n=split($4,a,":"); if (a[n]>49260 && a[n]<=50159) print $4}' | head -3)"
[ -z "$taken" ] || say "Already used in the new range: $taken"
[ "$MODE" = check ] && { say "Live conferences: $(live_conferences)"; exit 0; }

require_no_live_call
if [ "$MODE" = apply ]; then
  new_backup relay-capacity "$CONF"
  # "sed -i" would replace the file and its owner; write into it instead.
  updated="$(sed -E "s/^max-port=.*/max-port=$MAX_PORT/; s/^user-quota=.*/user-quota=$USER_QUOTA/; s/^total-quota=.*/total-quota=$TOTAL_QUOTA/" "$CONF")"
  printf '%s\n' "$updated" | grep -q '^static-auth-secret=' || die "the new settings look incomplete"
  printf '%s\n' "$updated" > "$CONF"
else
  BACKUP="$(latest_backup relay-capacity)"
  [ -s "$BACKUP$CONF" ] || die "the backup has no relay settings"
  # Copying over the file keeps its owner and permissions.
  cp "$BACKUP$CONF" "$CONF"
fi
systemctl restart coturn
sleep "$PAUSE"
systemctl is-active --quiet coturn || die "coturn did not start. Run this script again with rollback."
grep -E '^(min-port|max-port|user-quota|total-quota)=' "$CONF"
say "Now run, from the frontend repository: node scripts/measureLiveClassroom.mjs join --relay --runs 3"
