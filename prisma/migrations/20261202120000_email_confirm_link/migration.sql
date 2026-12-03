-- Sign-up creates the account straight away; the email is confirmed later
-- through a link. Accounts that already exist confirmed their email with the
-- old 6-digit code or through Google, so they count as confirmed.
ALTER TABLE "User" ADD COLUMN "emailVerifiedAt" TIMESTAMP(3);
ALTER TABLE "User" ADD COLUMN "emailConfirmTokenHash" TEXT;
ALTER TABLE "User" ADD COLUMN "emailConfirmSentAt" TIMESTAMP(3);

UPDATE "User" SET "emailVerifiedAt" = "createdAt";

-- CreateIndex
CREATE UNIQUE INDEX "User_emailConfirmTokenHash_key" ON "User"("emailConfirmTokenHash");
