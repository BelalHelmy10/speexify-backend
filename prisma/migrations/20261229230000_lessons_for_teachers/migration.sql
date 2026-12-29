-- Lessons for teachers: Resources, sharing with an admin's yes, and copies.
-- AlterTable
ALTER TABLE "LessonDraft" ADD COLUMN     "copyOfId" TEXT,
ADD COLUMN     "inResources" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "sharing" TEXT NOT NULL DEFAULT 'private',
ADD COLUMN     "taughtAt" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "LessonDraft_sharing_idx" ON "LessonDraft"("sharing");

