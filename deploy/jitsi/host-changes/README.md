# Changes to the video server

**Status: prepared and practised with stand-ins, not applied.** Each script
only checks unless you add `apply` or `rollback`. Both refuse to run if a
lesson is live, or if that cannot be confirmed. `apply` makes a backup first.

Copy `deploy/jitsi` to the host. Run the scripts from that copy, one change at
a time and outside lesson hours:

| Order | Script | What it does | What restarts |
| --- | --- | --- | --- |
| 1 | `pin-images.sh` | Keeps the exact Jitsi images running today | All four Jitsi containers |
| 2 | `access-control.sh` | Stops removed learners from returning | Prosody, Jicofo, web |
| 3 | `relay-capacity.sh` | Relay ports: 101 → 1,000. Quotas: 12 → 60 and 120 → 900 | coturn |

```sh
bash host-changes/pin-images.sh            # check only
bash host-changes/pin-images.sh apply
bash host-changes/pin-images.sh rollback
```

After each change, run `measureLiveClassroom.mjs join` with `--runs 3`, then
again with `--bridge` and with `--relay`. If any run fails, roll that change
back before starting the next.

- **After `access-control.sh`:** it must report `401` for an unsigned request.
  Then set `JITSI_ACCESS_URL=https://meet.speexify.com/speexify-access/remove`
  on Render. In an isolated lesson, check that a removed learner is refused with
  their old token and can return once the teacher lets them back in. To roll
  back, remove `JITSI_ACCESS_URL` first.
- **Before `relay-capacity.sh`:** if the server has a cloud firewall, allow UDP
  49160–50159 there.

Run the practice version on any computer with `bash host-changes/test.sh`. It
uses temporary files and stand-ins, so it does not prove the real containers
accept a change. The scripts' own checks and the live checks above do that.

## Media measurements and adaptive video

The optional iframe monitor must run on the Jitsi origin. It uses the active
lib-jitsi-meet transport in this version of the web container. Retest the
conference lookup, statistics and sender limit whenever upgrading. Only the
top-level classroom parent on https://speexify.com or https://www.speexify.com
can start the monitor. It sends selected counters to that parent. The old
collector configuration remains the base file.

1. In the backend checkout, run the following with Node 22.18 or later.

   ```sh
   cd deploy/jitsi
   node rtcstats-collector/build-config.mjs > media-config.js
   node --check media-config.js
   bash host-changes/test.sh
   ```

2. Copy the directory with the generated file to the host. Run
   `bash host-changes/media-monitor.sh check` there. It refuses to overwrite
   changes made on the host. Install the updated collector image separately
   following its README. Check the service and available disk space.
3. Outside lessons, run `bash host-changes/media-monitor.sh apply`. This
   backs up the old file and restarts only the web container. Verify
   `speexify-quality` appears in the served config. In an isolated two-person
   test on the supported classroom origin verify first_audio, first_video and
   media_sample events. Verify bidirectional recovery after an outage and
   quality changes without a new iframe. Use the real served configuration
   for acceptance, with no monitor injection in test browsers.
4. On a failed check, run `bash host-changes/media-monitor.sh rollback` when
   idle. The classroom still supports Jitsi's native adaptation and manual
   receive quality via the iframe API.

## Capacity and image locking

Run `bash host-changes/sample-capacity.sh 60 60` on the host to capture an
hour of aggregate samples. The first argument is the sample count and the
second is spacing in seconds. Run it through peak hours. TURN UDP ports are
a usage proxy. A single participant can have multiple allocations.

The explicit `compose.pinned.yml` override contains the exact December 23
running image digests. It was validated with `docker compose config --images`.
For a staging copy use `docker compose -f docker-compose.yml -f compose.pinned.yml config --images`
and retain both files in subsequent commands. The existing pin-images script
is the separate production option for a host using only its base Compose file.
