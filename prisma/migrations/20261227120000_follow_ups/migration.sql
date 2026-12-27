-- Follow-ups: people who want the course but haven't started, and what
-- happened with each of them.
-- CreateTable
CREATE TABLE "FollowUp" (
    "id" SERIAL NOT NULL,
    "name" TEXT NOT NULL,
    "phone" TEXT,
    "reason" TEXT NOT NULL DEFAULT 'other',
    "note" TEXT NOT NULL DEFAULT '',
    "interest" INTEGER NOT NULL DEFAULT 3,
    "nextContactOn" DATE,
    "state" TEXT NOT NULL DEFAULT 'open',
    "wants" TEXT,
    "goal" TEXT,
    "country" TEXT,
    "language" TEXT NOT NULL DEFAULT 'ar',
    "source" TEXT,
    "planDiscussed" TEXT,
    "sourceKey" TEXT,
    "learnerId" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FollowUp_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FollowUpEntry" (
    "id" SERIAL NOT NULL,
    "followUpId" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "note" TEXT NOT NULL DEFAULT '',
    "actorId" INTEGER,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FollowUpEntry_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "FollowUp_sourceKey_key" ON "FollowUp"("sourceKey");

-- CreateIndex
CREATE INDEX "FollowUp_state_nextContactOn_idx" ON "FollowUp"("state", "nextContactOn");

-- CreateIndex
CREATE INDEX "FollowUp_phone_idx" ON "FollowUp"("phone");

-- CreateIndex
CREATE INDEX "FollowUp_learnerId_idx" ON "FollowUp"("learnerId");

-- CreateIndex
CREATE INDEX "FollowUpEntry_followUpId_at_idx" ON "FollowUpEntry"("followUpId", "at");

-- AddForeignKey
ALTER TABLE "FollowUp" ADD CONSTRAINT "FollowUp_learnerId_fkey" FOREIGN KEY ("learnerId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FollowUpEntry" ADD CONSTRAINT "FollowUpEntry_followUpId_fkey" FOREIGN KEY ("followUpId") REFERENCES "FollowUp"("id") ON DELETE CASCADE ON UPDATE CASCADE;

