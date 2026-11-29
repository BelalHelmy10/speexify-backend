# Session join and leave activity

The admin Session Operations drawer displays each participant's latest Join and Leave clicks and their individual action history. These are click records, not attendance or proof of media connection. A confirmed leave click is recorded inside the Speexify classroom or its waiting room; closing a tab, a dropped connection, or leaving an external meeting cannot reliably be recorded as a leave click. External meeting links record the Join click where the session is known.

The client queues actions for up to 24 hours when delivery fails and retries them while the user is signed in. A unique event ID makes retries idempotent. The recorded time comes from the participant's device, limited to 24 hours from server receipt; outside that range the server uses receipt time. Admin impersonation is excluded. Events recorded before deployment cannot be reconstructed.

Apply migrations `20261130010000_classroom_monitor` and `20261130020000_session_activity` before deploying the corresponding frontend and backend. Verify in staging with teacher and learner accounts, a classroom and external meeting link, the waiting room, an explicit leave, a retry after network loss, and an admin session detail view. Verify that a non-admin cannot fetch the admin activity endpoint. Do not use a customer lesson for this check.
