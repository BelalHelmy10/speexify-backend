-- The real test exercise of an IELTS lesson, and the narrator's fixed lines.
-- AlterTable
ALTER TABLE "LessonDraft" ADD COLUMN     "exam" JSONB,
ADD COLUMN     "examAt" TIMESTAMP(3),
ADD COLUMN     "examError" TEXT;

-- CreateTable
CREATE TABLE "VoiceLine" (
    "id" TEXT NOT NULL,
    "sound" BYTEA NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VoiceLine_pkey" PRIMARY KEY ("id")
);

