CREATE TABLE "TrialInvite" (
 "id" TEXT PRIMARY KEY, "token" TEXT NOT NULL, "name" TEXT NOT NULL, "phone" TEXT NOT NULL,
 "locale" TEXT NOT NULL DEFAULT 'ar' CHECK ("locale" IN ('en','ar')),
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "expiresAt" TIMESTAMP(3) NOT NULL,
 "revokedAt" TIMESTAMP(3), "bookingId" TEXT,
 CONSTRAINT "TrialInvite_token_format" CHECK ("token" ~ '^[a-f0-9]{64}$'),
 CONSTRAINT "TrialInvite_bookingId_fkey" FOREIGN KEY ("bookingId") REFERENCES "TrialBooking"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "TrialInvite_token_key" ON "TrialInvite"("token");
CREATE UNIQUE INDEX "TrialInvite_bookingId_key" ON "TrialInvite"("bookingId");
CREATE INDEX "TrialInvite_createdAt_idx" ON "TrialInvite"("createdAt");
