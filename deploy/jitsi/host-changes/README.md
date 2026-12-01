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
