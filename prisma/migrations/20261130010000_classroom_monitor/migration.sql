CREATE TABLE "ClassroomMonitorSignal" (
  "sessionId" INTEGER NOT NULL REFERENCES "Session"("id") ON DELETE CASCADE,
  "userId" INTEGER NOT NULL REFERENCES "User"("id") ON DELETE CASCADE,
  "clientId" VARCHAR(80) NOT NULL,
  "sequence" INTEGER NOT NULL,
  "state" VARCHAR(24) NOT NULL,
  "issue" VARCHAR(80),
  "issueAt" TIMESTAMP(3),
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("sessionId", "userId", "clientId")
);
CREATE INDEX "ClassroomMonitorSignal_updatedAt_idx" ON "ClassroomMonitorSignal"("updatedAt");
