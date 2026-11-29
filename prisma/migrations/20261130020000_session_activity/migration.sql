CREATE TABLE "SessionActivityEvent" (
  "eventId" VARCHAR(80) PRIMARY KEY,
  "sessionId" INTEGER NOT NULL REFERENCES "Session"("id") ON DELETE CASCADE,
  "userId" INTEGER NOT NULL REFERENCES "User"("id") ON DELETE CASCADE,
  "action" VARCHAR(12) NOT NULL,
  "occurredAt" TIMESTAMP(3) NOT NULL,
  "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "SessionActivityEvent_sessionId_occurredAt_idx" ON "SessionActivityEvent"("sessionId", "occurredAt");
