#!/bin/bash
# Sets up a separate relay that answers on TCP 443, for networks that block
# everything else. Run as root on a NEW, empty Ubuntu server, never on the
# video host: 443 there belongs to the website. See README.md.
#
#   RELAY_HOST=relay.speexify.com CERT_EMAIL=you@example.com bash setup.sh
#
# The shared secret must already be in /root/.turn_secret (mode 600).
set -euo pipefail
: "${RELAY_HOST:?set RELAY_HOST}" "${CERT_EMAIL:?set CERT_EMAIL}"
SECRET_FILE=/root/.turn_secret

[ "$(id -u)" = 0 ] || { echo "run as root"; exit 1; }
[ -s "$SECRET_FILE" ] || { echo "missing $SECRET_FILE"; exit 1; }
if [ -d /opt/jitsi ] || ss -Hltn 'sport = :443' | grep -q .; then
  echo "This server already uses port 443 or runs Jitsi. Use a new one."; exit 1
fi
PUBLIC_IP="$(ip -4 route get 1.1.1.1 | grep -oP 'src \K\S+')"
getent ahostsv4 "$RELAY_HOST" | grep -q "^$PUBLIC_IP " || {
  echo "$RELAY_HOST does not point to $PUBLIC_IP yet. Add the DNS record first."; exit 1
}

apt-get update -q
DEBIAN_FRONTEND=noninteractive apt-get install -yq coturn certbot
systemctl stop coturn

# Copies the certificate where coturn can read it, now and after each renewal.
install -d -m 750 -o root -g turnserver /etc/coturn-certs
cat > /etc/letsencrypt/renewal-hooks/deploy/coturn.sh <<HOOK
#!/bin/bash
set -e
install -m 640 -o root -g turnserver /etc/letsencrypt/live/$RELAY_HOST/fullchain.pem /etc/coturn-certs/fullchain.pem
install -m 640 -o root -g turnserver /etc/letsencrypt/live/$RELAY_HOST/privkey.pem /etc/coturn-certs/key.pem
systemctl restart coturn
HOOK
chmod 755 /etc/letsencrypt/renewal-hooks/deploy/coturn.sh

umask 027
cat > /etc/turnserver.conf <<CONF
listening-port=3478
tls-listening-port=443
listening-ip=$PUBLIC_IP
relay-ip=$PUBLIC_IP
min-port=49160
max-port=50159
realm=$RELAY_HOST
server-name=$RELAY_HOST
fingerprint
use-auth-secret
static-auth-secret=$(cat "$SECRET_FILE")
cert=/etc/coturn-certs/fullchain.pem
pkey=/etc/coturn-certs/key.pem
no-tlsv1
no-tlsv1_1
no-multicast-peers
no-cli
no-tcp-relay
stale-nonce=600
user-quota=60
total-quota=900
no-software-attribute
log-file=syslog
# Never relay into private networks, or this server's own services.
denied-peer-ip=0.0.0.0-0.255.255.255
denied-peer-ip=10.0.0.0-10.255.255.255
denied-peer-ip=100.64.0.0-100.127.255.255
denied-peer-ip=127.0.0.0-127.255.255.255
denied-peer-ip=169.254.0.0-169.254.255.255
denied-peer-ip=172.16.0.0-172.31.255.255
denied-peer-ip=192.168.0.0-192.168.255.255
denied-peer-ip=224.0.0.0-255.255.255.255
denied-peer-ip=::1
denied-peer-ip=fc00::-fdff:ffff:ffff:ffff:ffff:ffff:ffff:ffff
denied-peer-ip=fe80::-febf:ffff:ffff:ffff:ffff:ffff:ffff:ffff
CONF
chown root:turnserver /etc/turnserver.conf
chmod 640 /etc/turnserver.conf
umask 022

# coturn runs without root, so it needs permission to use a port below 1024.
install -d /etc/systemd/system/coturn.service.d
cat > /etc/systemd/system/coturn.service.d/port-443.conf <<'UNIT'
[Service]
AmbientCapabilities=CAP_NET_BIND_SERVICE
LimitNOFILE=65536
UNIT
systemctl daemon-reload

certbot certonly --standalone --non-interactive --agree-tos -m "$CERT_EMAIL" -d "$RELAY_HOST"
bash /etc/letsencrypt/renewal-hooks/deploy/coturn.sh
systemctl enable coturn
sleep 3
systemctl is-active --quiet coturn || { journalctl -u coturn -n 20 --no-pager | grep -v secret; exit 1; }
ss -Hltn 'sport = :443' | grep -q . || { echo "coturn is not listening on 443"; exit 1; }
echo "Relay ready on $RELAY_HOST:443. Continue with the checks in README.md."
