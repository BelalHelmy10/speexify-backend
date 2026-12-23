#!/bin/bash
# Read-only. No room, endpoint or network addresses are recorded.
set -euo pipefail
count="${1:-1}"
interval="${2:-60}"
printf 'utc,conferences,endpoints,stress,in_bps,out_bps,turn_udp_ports,load1,available_kib\n'
for ((i=0; i<count; i++)); do
  gauges="$(docker exec jitsi-jvb-1 curl --max-time 4 -fsS http://127.0.0.1:8080/metrics |
    awk '/^jitsi_jvb_(conferences|current_endpoints|stress|incoming_bitrate|outgoing_bitrate) / {g[$1]=$2}
      END { if (length(g)!=5) exit 1
        print g["jitsi_jvb_conferences"] "," g["jitsi_jvb_current_endpoints"] "," g["jitsi_jvb_stress"] "," g["jitsi_jvb_incoming_bitrate"] "," g["jitsi_jvb_outgoing_bitrate"] }')"
  ports="$(ss -Hlunp | awk '/turnserver/ {n=split($4,a,":"); if(a[n]>=49160 && a[n]<=50159) used[a[n]]=1} END {print length(used)}')"
  printf '%s,%s,%s,%s,%s\n' "$(date -u +%FT%TZ)" "$gauges" "$ports" "$(cut -d' ' -f1 /proc/loadavg)" "$(awk '/^MemAvailable:/ {print $2}' /proc/meminfo)"
  if ((i+1<count)); then sleep "$interval"; fi
done
