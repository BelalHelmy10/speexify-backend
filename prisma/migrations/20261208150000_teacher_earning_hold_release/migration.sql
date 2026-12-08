-- Trainer pay is held until feedback and homework are done; an admin can
-- release a held earning by hand, with a note.
ALTER TABLE "TeacherEarning"
  ADD COLUMN "holdReleasedAt" TIMESTAMP(3),
  ADD COLUMN "holdReleasedById" INTEGER,
  ADD COLUMN "holdReleaseNote" TEXT;
