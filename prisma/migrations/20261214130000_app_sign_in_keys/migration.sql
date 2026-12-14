-- Face ID / fingerprint sign-in keys for the learner app (hashes only).
CREATE TABLE "AppSignInKey" (
    "id" SERIAL NOT NULL,
    "userId" INTEGER NOT NULL,
    "keyHash" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUsedAt" TIMESTAMP(3),

    CONSTRAINT "AppSignInKey_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AppSignInKey_keyHash_key" ON "AppSignInKey"("keyHash");
CREATE INDEX "AppSignInKey_userId_idx" ON "AppSignInKey"("userId");

ALTER TABLE "AppSignInKey" ADD CONSTRAINT "AppSignInKey_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
