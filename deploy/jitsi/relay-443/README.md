# Relay on TCP port 443

Some networks only allow web traffic (TCP port 443). Today's relay answers on
3478 and 5349, so people there cannot connect to a lesson.

## Why a separate server

Port 443 on the video host belongs to the website and the call itself. The
[official shared-port setup](https://jitsi.github.io/handbook/docs/devops-guide/turn)
puts a router in front of both: if it fails, every call fails, and the web
server no longer sees visitors' real addresses. A small separate relay changes
nothing for calls that already work, takes relay traffic off the video host,
and is undone by restoring the previous relay settings.

**Status: prepared, not installed.** Nobody has run `setup.sh` on a server.

## You need

1. A new Ubuntu 24.04 server in Frankfurt. 1 CPU and 1 GB is enough to start,
   but check its included traffic: a relayed two-person call can use about
   1–2 GB an hour in each direction.
2. A DNS record such as `relay.speexify.com` that points straight to it (not
   through a proxy).
3. In its cloud firewall: TCP 80 (certificate renewal), TCP 443, UDP and TCP
   3478, UDP 49160–50159, and SSH from you.
4. The current relay secret. Copy it from server to server into
   `/root/.turn_secret` with mode 600. Never put it in a chat, ticket or
   repository.

## Set up and test

```sh
RELAY_HOST=relay.speexify.com CERT_EMAIL=<address> bash setup.sh
```

Before lessons use it, allow **only** TCP 443 to this server from the test
computer and test a relayed connection with short-lived credentials.

## Start using it (when no lesson is live)

1. Back up `/opt/jitsi/.env` on the video host. Change two values:

   ```
   TURNS_HOST=relay.speexify.com
   TURNS_PORT=443
   ```

   Leave `TURN_HOST` as it is. The deployed template has one `TURNS_PORT` for
   every secure relay, so the old 5349 entry is no longer offered. The plain
   relay on 3478 stays.
2. Recreate only Prosody: `cd /opt/jitsi && docker compose up -d --no-deps --pull never prosody`
3. On Render, add `turns:relay.speexify.com:443?transport=tcp` to `TURN_URLS`,
   so direct screen sharing can use it too. This needs `TURN_SECRET` to be the
   same relay secret; check that first.

## Accept it only if

- Three runs of `DIAGNOSTIC_TURN_443=1 node scripts/diagnoseLiveClassroom.mjs relay`
  carry audio and video both ways **through the new host on 443**.
- In the backend runtime, `node scripts/checkScreenShareIce.js --require-443`
  confirms that authenticated screen-share ICE entries include TLS over TCP
  port 443. Verify direct screen sharing on the restricted network too.
- A real device on a network that allows only TCP 443 can hear and see.
- `measureLiveClassroom.mjs join --relay --runs 3` still passes.

## Roll back

Restore the two values and recreate only Prosody, when no lesson is live. Take
the new entry out of `TURN_URLS`. Keep the server until the old settings pass
the same checks.
