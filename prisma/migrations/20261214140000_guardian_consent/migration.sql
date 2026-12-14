-- When a parent or guardian made the account for their child and confirmed consent.
ALTER TABLE "User" ADD COLUMN "guardianConsentAt" TIMESTAMP(3);
