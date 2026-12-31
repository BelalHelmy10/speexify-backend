-- The homework every lesson from the lesson maker gets.
-- AlterTable
ALTER TABLE "LessonDraft" ADD COLUMN     "homework" JSONB,
ADD COLUMN     "homeworkAt" TIMESTAMP(3),
ADD COLUMN     "homeworkError" TEXT;

