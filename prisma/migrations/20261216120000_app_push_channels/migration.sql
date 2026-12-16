-- Which Android notification channels the learner app on a phone has made.
-- Phones on older app versions stay at 1 and keep getting the one channel they know.
ALTER TABLE "AppPushToken" ADD COLUMN "channels" INTEGER NOT NULL DEFAULT 1;
