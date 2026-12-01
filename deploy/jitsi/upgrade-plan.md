# Moving Jitsi to a fixed stable release

**Status: planned, not started.** The video host runs `unstable` images built
on 3 December 2025. On 1 December 2026, the newest stable release was
`stable-11509-1`
([releases](https://github.com/jitsi/docker-jitsi-meet/releases)). Check again
before starting.

## First: freeze what works

`host-changes/pin-images.sh` gives today's images their own name, so an
accidental `docker compose pull` cannot replace them. It downloads nothing and
can be undone. Do this whether or not the upgrade happens.

## Why this is not a quick version change

These came from a summary of the release page. Read the full release notes
and compare both versions' `docker-compose.yml` and templates before
rehearsing.

| Release | Change | What it affects here |
| --- | --- | --- |
| `stable-11146` | Containers run without root | Ownership of everything in `/opt/jitsi/.jitsi-meet-cfg` |
| `stable-11146` | The web container uses ports 8000 and 8443 | Port mappings, certificate renewal, `nginx-custom` routes |
| `stable-11146` | Images moved to GHCR | Every `image:` line |
| `stable-11146` | Bridge websocket support removed | Confirm the bridge uses data channels (we already prefer them) |
| `stable-11248` | `ENABLE_ICE_RESTART_ON_NETWORK_CHANGE` added | **Possible benefit:** recovery when someone moves from Wi-Fi to mobile data |
| Several | Prosody modules and templates changed | `speexify_token_moderator`, `speexify_access`, relay settings |

Our code also depends on these, so check each one:

- The **`errorOccurred` payload**, with details inside `error`
  (`classifyCallError` in the frontend).
- **`participantKickedOut`**, which says whether the local person was removed.
- **`sendEndpointTextMessage`** and its received event, which carry the
  "still here" pulse.
- **`lib-jitsi-meet`** names used by `classroomScreenBridge.mjs`, including
  `createLocalTracksFromMediaStreams`.
- **rtcstats** still connects to the collector.

## Rehearse on a separate server

Never on the video host. Use a temporary server of the same size, its own
domain, and a **new** test token secret. Keep it until the live release has
been stable for two weeks.

1. Install the chosen release with our settings, plugins, routes and relay.
2. Confirm that a person without a token is refused, a learner who joins first
   is not a moderator, and a removed learner cannot return.
3. From the frontend repository, with `NEXT_PUBLIC_JITSI_DOMAIN` and
   `JITSI_JWT_SECRET_FILE` set for the rehearsal:
   - `diagnoseLiveClassroom.mjs` with `p2p`, `bridge` and `relay`
   - `checkLiveClassroomAdmission.mjs`
   - `measureLiveClassroom.mjs`: `join`, `join --bridge` and `join --relay` (5
     runs each); `outage --seconds 25`, with and without `--bridge` (3 runs
     each); `expiry --bridge`, `reconnect` and `close --abrupt` (3 runs each)
   - `measureLiveScreenShare.mjs --viewers 3`, then again with `--drop`
4. On a real iPhone and Android phone, test a full call and Wi-Fi to mobile
   data. Compare with `ENABLE_ICE_RESTART_ON_NETWORK_CHANGE` on and off.

**Go ahead only if** every check passes and no median join time is more than
20% slower than the same check on the current version.

## Switch, and go back

Switch to the rehearsed server instead of upgrading the live one in place:

1. At least a day before, lower the DNS expiry for `meet.speexify.com` to 5
   minutes.
2. With no lesson live, set up the new server with the production domain,
   certificate, token secret and relay secret. Copy secrets from server to
   server. Run the checks against its address before changing DNS.
3. Change DNS. New calls use the new server. Once the old server has no
   conferences, repeat the live checks.
4. **To go back, point DNS to the old server again.** Leave that server
   unchanged and running for two weeks. Change any token or relay secret on
   both servers and Render together, or not at all.

During the DNS change, people can briefly reach different servers and not see
each other. Choose a quiet time, and wait out the old expiry before the first
lesson.
