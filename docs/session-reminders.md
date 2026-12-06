# Session reminders and device notifications

Individual lessons, group lessons, and TRAINING meetings share one reminder
pipeline. Active learners, the assigned trainer, and the training organizer
receive reminders; canceled participants and disabled accounts are excluded.

## Schedule and preferences

The default times are 1 hour before, 15 minutes before, and the scheduled start.
Settings also offers 24 hours, 6 hours, and 30 minutes. Users can select multiple
times and independently disable email, website, or device reminders. A previous
`reminderLeadTime: "none"` remains an opt-out. Other legacy single-time selections
use the new standard schedule until the user chooses explicit `reminderTimes`.
An explicit empty `reminderTimes` array disables every reminder.

Learners receive one email per event with Arabic first (RTL), then English
(LTR), regardless of their saved account language. This covers booking,
rescheduling, cancellation, feedback, homework assignment/review, and every
session reminder stage. Website alerts and device reminders also contain both
languages. Teachers and training organizers keep their existing language behavior,
including teachers attending training as participants.

Session emails, website notifications, and device notifications link to the protected
session details page. Each language section in an email opens the matching
Arabic or English page; learner device reminders open the Arabic page. Homework
links open the exact assignment, and feedback links open the session's lesson
recap. The existing login `next`
parameter returns signed-out users to that same page. Classroom joining rules
still apply. Start-time messages describe the scheduled time, not a claim that
the trainer has connected.

## How delivery works

The API reconciles upcoming sessions every 30 seconds into `NotificationDelivery`
rows, one per recipient, stage, and channel (and per subscription for device
delivery). Scanning the session source of truth covers all booking paths and
recovers work after restarts. Jobs are created ahead of their due time, not sent
early. New bookings skip stages before the booking was created.

`deliveryKey` has a unique database constraint and includes the session's start
instant. Concurrent schedulers cannot create duplicate jobs, and rescheduling
produces distinct jobs. Delivery rechecks status, start time, active membership,
account state, preferences, and expiry immediately before sending. Old jobs for
canceled or moved sessions become CANCELED or EXPIRED without being sent.

The delivery loop checks every 5 seconds, claims rows atomically, and processes
up to 100 jobs with concurrency 5. Website records have their own unique key.
Email retries use a stable Resend `Idempotency-Key`. Push retries reuse a Web
Push topic, and notifications replace previous reminders for the same session.
These mechanisms reduce duplicates; provider/device receipt is not an exactly
once guarantee.

One-hour, 30-minute, 15-minute, and start reminders expire two minutes after
their due time. Optional 24-hour and 6-hour reminders have a ten-minute grace
period. Temporary reminder failures retry after 10, 30, and 60 seconds within
expiry; permanent failures or five attempts need attention. Non-reminder email
retries retain their existing backoff. A device reporting 404/410 is removed.
The admin delivery screen includes channels, canceled/expired jobs, failures,
and bounded manual retry. A retry cannot force a future reminder to send early.
Website alerts reconnect after stream interruptions and check recent reminders
through the existing 30-second polling fallback. A shared client guard prevents
duplicate pop-ups from overlapping desktop/mobile headers or stream/poll events.

Reminders queued before bilingual delivery was deployed are refreshed just
before their first delivery attempt. Content from an already attempted delivery
stays unchanged so retries retain the same provider idempotency key and body.

## Deployment

1. Deploy the database migration `20261201190000_session_reminders_push` before
   starting the new backend. The normal `npm run prisma:migrate` deploy command
   applies it. Build/generate the Prisma client using the updated schema.
   Also apply `20261204173000_reminder_delivery_constraints`: it expands the
   original email-only outbox checks to allow website/device channels and
   canceled, expired, or exhausted delivery states. Without it, a website
   reminder rejects the entire scheduling batch, including its email rows.
2. Keep the existing `RESEND_API_KEY`, `EMAIL_FROM`, and `FRONTEND_URL` configured
   on the backend. `FRONTEND_URL` must be the real website origin so email links
   point to the correct session pages.
3. Run `npm run push:configure` in the backend checkout. It writes a VAPID key
   pair into the ignored backend `.env` without printing the private key and
   preserves any existing complete pair. Transfer `VAPID_PUBLIC_KEY`,
   `VAPID_PRIVATE_KEY`, and `VAPID_SUBJECT` to the production backend environment
   through the deployment secret manager. Keep the same pair across deployments;
   the private key must never be placed in frontend variables or committed.
4. Deploy the frontend. It obtains only the public key from the authenticated
   `/api/notifications/push/config` endpoint. If server keys are absent, the UI
   explains that device notifications are being set up; email and website
   reminders remain independent.
5. The API's normal `node index.js` start command runs both reconciliation and
   delivery, so reminders do not depend on an undeployed separate worker.
   Dedicated `npm run worker:session-reminders` and
   `npm run worker:notification-delivery` processes remain supported. Multiple
   processes are safe. Set `SESSION_REMINDERS_ENABLED=false` on the API only if
   reconciliation is deliberately moved to a dedicated continuously running
   worker. `REMINDER_INTERVAL_MS` defaults to 30000;
   `NOTIFICATION_DELIVERY_INTERVAL_MS` defaults to 5000;
   `NOTIFICATION_DELIVERY_BATCH_SIZE` defaults to 100.

There is no frontend VAPID environment variable, notification vendor dashboard,
or native mobile application required. The backend needs outbound HTTPS to
browser push services. Subscription endpoints are restricted to known browser
push hosts to prevent arbitrary server-side requests.

## Device setup and smoke check

Open Settings → Notifications → Notifications on this device. Enable it and
accept the browser's own permission prompt, then use Send test notification.
On iPhone/iPad, first add Speexify to the Home Screen and open that installed
web app. Each device must opt in separately; prior organizational permission
does not bypass the browser/OS permission prompt.

The service worker handles notification events only; it does not cache pages
or authenticated API responses. It checks an account identity stored on the
device before displaying/opening a notification. Logout clears that identity,
closes old notices, and removes the subscription when the server is reachable.
Account switching requires enabling this device for the new account. The server
also rechecks subscription ownership before delivery.

After deployment, test a real learner/trainer booking across the one-hour,
15-minute, and start stages; inspect each channel in the delivery screen. Move
or cancel another booking before its next reminder and confirm no stale alert
arrives. Verify links when signed out, Arabic settings, and a real iPhone or
Android device with the website closed. Connectivity, Focus/Do Not Disturb,
browser restrictions, and email providers can delay or silence alerts.

## Automated checks

Backend tests cover schedule generation, late bookings, duplicate reconciliation,
concurrent claims, ambiguous email retries, canceled/moved sessions, opt-outs,
expired subscriptions, authorization, CSRF, and unsafe endpoint rejection.
Frontend tests exercise actual service-worker handlers and notification grouping
so session links survive stacked reminder cards. These checks do not contact
real recipients or substitute for the live-provider/device smoke check.
