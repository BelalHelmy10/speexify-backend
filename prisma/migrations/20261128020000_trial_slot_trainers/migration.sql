-- Availability can now belong to a trainer: several rows may share a start time
-- (one per trainer, plus at most one unassigned row).
ALTER TABLE "TrialSlot" ADD COLUMN "trainerId" INTEGER;
ALTER TABLE "TrialSlot" ADD CONSTRAINT "TrialSlot_trainerId_fkey" FOREIGN KEY ("trainerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "TrialSlot" ADD CONSTRAINT "TrialSlot_trainer_one_place" CHECK ("trainerId" IS NULL OR "capacity" = 1);
DROP INDEX "TrialSlot_startAt_key";
CREATE INDEX "TrialSlot_startAt_idx" ON "TrialSlot"("startAt");
CREATE UNIQUE INDEX "TrialSlot_startAt_trainerId_key" ON "TrialSlot"("startAt", "trainerId");
CREATE UNIQUE INDEX "TrialSlot_unassigned_startAt_key" ON "TrialSlot"("startAt") WHERE "trainerId" IS NULL;
