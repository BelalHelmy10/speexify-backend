-- A trainer can mark a learner absent from the after-class card, with an
-- optional note. The admin reviews each absence on /admin/absences.
ALTER TABLE "SessionParticipant"
  ADD COLUMN "absenceMarkedAt" TIMESTAMP(3),
  ADD COLUMN "absenceMarkedById" INTEGER,
  ADD COLUMN "absenceNote" TEXT,
  ADD COLUMN "absenceReviewedAt" TIMESTAMP(3),
  ADD COLUMN "absenceReviewedById" INTEGER;

CREATE INDEX "SessionParticipant_absenceMarkedAt_idx" ON "SessionParticipant"("absenceMarkedAt");
