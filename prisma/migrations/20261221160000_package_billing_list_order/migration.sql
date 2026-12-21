-- Course payments list: the team can take a pack off the list (hiddenAt)
-- and arrange the list by dragging (position). The pack itself is untouched.
ALTER TABLE "PackageBilling" ADD COLUMN "hiddenAt" TIMESTAMP(3),
ADD COLUMN "position" DOUBLE PRECISION;
