-- A trial booking now creates its classroom session straight away. This links the two.
ALTER TABLE "TrialBooking" ADD COLUMN "sessionId" INTEGER;
CREATE UNIQUE INDEX "TrialBooking_sessionId_key" ON "TrialBooking"("sessionId");
ALTER TABLE "TrialBooking" ADD CONSTRAINT "TrialBooking_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "Session"("id") ON DELETE SET NULL ON UPDATE CASCADE;
