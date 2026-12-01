-- AlterTable: an admin can link a trial booking to the learner's account
ALTER TABLE "TrialBooking" ADD COLUMN "learnerId" INTEGER;

-- CreateIndex
CREATE INDEX "TrialBooking_learnerId_idx" ON "TrialBooking"("learnerId");

-- AddForeignKey
ALTER TABLE "TrialBooking" ADD CONSTRAINT "TrialBooking_learnerId_fkey" FOREIGN KEY ("learnerId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
