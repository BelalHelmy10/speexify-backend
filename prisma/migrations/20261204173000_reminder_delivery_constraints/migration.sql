-- The original email outbox constraints predate website/device reminders.
-- A mixed-channel createMany is atomic: rejecting IN_APP also prevented the
-- email reminders in the same batch from ever being queued.
BEGIN;

ALTER TABLE "NotificationDelivery"
  DROP CONSTRAINT "NotificationDelivery_channel_check",
  DROP CONSTRAINT "NotificationDelivery_status_check",
  ADD CONSTRAINT "NotificationDelivery_channel_check"
    CHECK ("channel" IN ('EMAIL', 'IN_APP', 'PUSH')),
  ADD CONSTRAINT "NotificationDelivery_status_check"
    CHECK ("status" IN (
      'PENDING', 'PROCESSING', 'SENT', 'FAILED',
      'BOUNCED', 'COMPLAINED', 'SUPPRESSED',
      'CANCELED', 'EXPIRED', 'EXHAUSTED'
    ));

COMMIT;
