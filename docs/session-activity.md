# Session join and leave activity

The admin Session Operations drawer displays each participant's latest Join and Leave clicks and their individual action history. These are click records, not attendance or proof of media connection. A confirmed leave click is recorded inside the Speexify classroom or its waiting room; closing a tab, a dropped connection, or leaving an external meeting cannot reliably be recorded as a leave click. External meeting links record the Join click where the session is known.

The client queues actions for up to 24 hours when delivery fails and retries them while the user is signed in. A unique event ID makes retries idempotent. The recorded time comes from the participant's device, limited to 24 hours from server receipt; outside that range the server uses receipt time. Admin impersonation is excluded. Events recorded before deployment cannot be reconstructed.

## Where a click came from

Each Join click is saved with its source: `website`, `app`, `email`, `shared` (a link an admin or a coach copied and sent, by WhatsApp for example) or `whatsapp` (the automatic reminder, when it is switched on). Clicks saved before December 24, 2026 have none.

A lesson on Google Meet is joined outside Speexify, so links in emails and messages go to `https://www.speexify.com/go/<lesson>-<person>-<signature>` first (`src/services/sessionActivity.js`; on the website `app/go/[token]/route.js`). It saves the click and passes the person on to wherever the lesson is now: its Google Meet, a coach's backup link, an outside link, or the classroom. Each person has their own link, so a forwarded link counts for the person it was made for. It signs nobody in.

- Link previews and mail scanners also open links. Only a browser opening the page is saved (`lib/goLink.mjs` on the website).
- An admin or a coach who opens someone else's link while signed in is not saved.
- If the server doesn't answer in time, the website passes the person on with the Google Meet code in the link, and that click is not saved.
- A free session's `/join` link is saved the same way once the session is open.
- A Google Meet link copied from Google Meet itself, or from a coach's Google Calendar, never touches Speexify and can't be saved.
- The Absences page counts joins from 30 minutes before the start, so a link opened the day before isn't taken for attendance.

Apply migrations `20261130010000_classroom_monitor` and `20261130020000_session_activity` before deploying the corresponding frontend and backend. Verify in staging with teacher and learner accounts, a classroom and external meeting link, the waiting room, an explicit leave, a retry after network loss, and an admin session detail view. Verify that a non-admin cannot fetch the admin activity endpoint. Do not use a customer lesson for this check.
