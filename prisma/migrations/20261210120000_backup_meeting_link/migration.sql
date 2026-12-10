-- Plan B: a teacher's permanent Google Meet link, and the record of a lesson
-- moved to it when the Speexify classroom failed.
ALTER TABLE "User" ADD COLUMN "backupMeetingUrl" TEXT;
ALTER TABLE "User" ADD COLUMN "backupMeetingCheckedAt" TIMESTAMP(3);
ALTER TABLE "User" ADD COLUMN "backupMeetingCheckedById" INTEGER;

ALTER TABLE "Session" ADD COLUMN "backupMeetingUrl" TEXT;
ALTER TABLE "Session" ADD COLUMN "backupMeetingAt" TIMESTAMP(3);
ALTER TABLE "Session" ADD COLUMN "backupMeetingById" INTEGER;
ALTER TABLE "Session" ADD COLUMN "backupMeetingReason" TEXT;
ALTER TABLE "Session" ADD COLUMN "backupMeetingNote" TEXT;
