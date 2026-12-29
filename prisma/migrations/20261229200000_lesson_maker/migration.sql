-- Lesson maker: lessons made from a coach's request (/admin/lesson-maker).
-- CreateTable
CREATE TABLE "LessonDraft" (
    "id" TEXT NOT NULL,
    "createdById" INTEGER,
    "request" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'planning',
    "title" TEXT NOT NULL DEFAULT 'New lesson',
    "group" TEXT NOT NULL DEFAULT 'Other',
    "level" TEXT,
    "minutes" INTEGER,
    "plan" JSONB,
    "slides" JSONB NOT NULL DEFAULT '[]',
    "log" JSONB NOT NULL DEFAULT '[]',
    "history" JSONB NOT NULL DEFAULT '[]',
    "error" TEXT,
    "costUsd" DECIMAL(10,4) NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "LessonDraft_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "LessonDraft_deletedAt_createdAt_idx" ON "LessonDraft"("deletedAt", "createdAt");

-- CreateIndex
CREATE INDEX "LessonDraft_createdById_idx" ON "LessonDraft"("createdById");

-- AddForeignKey
ALTER TABLE "LessonDraft" ADD CONSTRAINT "LessonDraft_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

