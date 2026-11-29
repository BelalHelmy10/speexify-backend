# Live classroom monitor

The admin dashboard links to `/admin/classrooms`. The admin-only API shows scheduled sessions that have not ended more than 15 minutes ago and sessions starting in the next hour. Sessions without an end time remain in the window for four hours after their start. The response is capped at 300 sessions and reports when it is truncated.

Apply the `20261130010000_classroom_monitor` migration before deploying the frontend and backend changes. The signal table uses authenticated user and session IDs, per-attempt client IDs, and a sequence number. Newer signals supersede out-of-order requests. Inactive records older than seven days are deleted opportunistically when new signals arrive.

The page reports video-room membership only when a browser has recently reported a join and is sending heartbeats. A signal expires after 75 seconds. Suspended tabs, network failures and closed browsers can therefore become unknown; the result is not formal attendance and does not establish that media is working. Waiting-room records are shown as admission requests, since a saved lobby record alone does not prove the learner is still waiting. Error messages are limited to known categories and cannot diagnose someone who never reaches the site. External meeting activity is not observable.

Before release, apply the migration to a staging database and test a paired classroom session, including lobby, reconnect, permission failure, multiple tabs, session end, and admin/non-admin access. Never use a live customer lesson for this check.
