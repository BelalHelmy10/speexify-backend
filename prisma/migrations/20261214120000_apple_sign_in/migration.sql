-- Sign in with Apple: Apple's stable id for the person, so they are found
-- again even when Apple doesn't send their email.
ALTER TABLE "User" ADD COLUMN "appleSub" TEXT;
CREATE UNIQUE INDEX "User_appleSub_key" ON "User"("appleSub");
