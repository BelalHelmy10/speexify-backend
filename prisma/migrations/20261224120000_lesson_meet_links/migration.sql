-- Lessons on Google Meet: one link per lesson, made from one Google account.
-- Everything starts switched off.
-- AlterTable
ALTER TABLE "User" ADD COLUMN     "callsOnMeet" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "googleMeetEmail" TEXT;

-- CreateTable
CREATE TABLE "SessionMeeting" (
    "id" SERIAL NOT NULL,
    "sessionId" INTEGER,
    "eventId" VARCHAR(64) NOT NULL,
    "url" TEXT,
    "status" VARCHAR(16) NOT NULL DEFAULT 'pending',
    "active" BOOLEAN NOT NULL DEFAULT false,
    "movedBackAt" TIMESTAMP(3),
    "startAt" TIMESTAMP(3) NOT NULL,
    "endAt" TIMESTAMP(3) NOT NULL,
    "coachEmail" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextTryAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastError" VARCHAR(300),
    "readyAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SessionMeeting_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MeetLinkSettings" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "mode" VARCHAR(16) NOT NULL DEFAULT 'off',
    "googleEmail" TEXT,
    "refreshToken" TEXT,
    "connectedAt" TIMESTAMP(3),
    "connectedById" INTEGER,
    "pausedUntil" TIMESTAMP(3),
    "problem" VARCHAR(16),
    "problemAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MeetLinkSettings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SessionMeeting_sessionId_key" ON "SessionMeeting"("sessionId");

-- CreateIndex
CREATE UNIQUE INDEX "SessionMeeting_eventId_key" ON "SessionMeeting"("eventId");

-- CreateIndex
CREATE INDEX "SessionMeeting_status_nextTryAt_idx" ON "SessionMeeting"("status", "nextTryAt");

-- AddForeignKey
ALTER TABLE "SessionMeeting" ADD CONSTRAINT "SessionMeeting_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "Session"("id") ON DELETE SET NULL ON UPDATE CASCADE;

