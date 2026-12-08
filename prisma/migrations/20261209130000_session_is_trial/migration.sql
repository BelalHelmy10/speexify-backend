-- Trial sessions: set up by an admin, no credit used, and the trainer's pay
-- waits for a level report as well as feedback and homework.
ALTER TABLE "Session" ADD COLUMN "isTrial" BOOLEAN NOT NULL DEFAULT false;
