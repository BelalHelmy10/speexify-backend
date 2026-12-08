-- A trainer can mark a finished session as "no homework this time", with a
-- reason; the after-class card then counts its homework step as done.
ALTER TABLE "Session"
  ADD COLUMN "homeworkSkippedAt" TIMESTAMP(3),
  ADD COLUMN "homeworkSkipReason" TEXT;
