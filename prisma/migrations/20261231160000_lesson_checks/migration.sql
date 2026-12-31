-- The second reader's findings, and which lessons a learner has had.
-- AlterTable
ALTER TABLE "LessonDraft" ADD COLUMN     "check" JSONB,
ADD COLUMN     "homeworkCheck" JSONB,
ADD COLUMN     "learnerId" INTEGER;

-- CreateTable
CREATE TABLE "LessonUse" (
    "id" SERIAL NOT NULL,
    "lessonId" TEXT NOT NULL,
    "learnerId" INTEGER NOT NULL,
    "sessionId" INTEGER NOT NULL,
    "usedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LessonUse_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "LessonUse_learnerId_usedAt_idx" ON "LessonUse"("learnerId", "usedAt");

-- CreateIndex
CREATE UNIQUE INDEX "LessonUse_lessonId_learnerId_sessionId_key" ON "LessonUse"("lessonId", "learnerId", "sessionId");

-- AddForeignKey
ALTER TABLE "LessonDraft" ADD CONSTRAINT "LessonDraft_learnerId_fkey" FOREIGN KEY ("learnerId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LessonUse" ADD CONSTRAINT "LessonUse_lessonId_fkey" FOREIGN KEY ("lessonId") REFERENCES "LessonDraft"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LessonUse" ADD CONSTRAINT "LessonUse_learnerId_fkey" FOREIGN KEY ("learnerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

