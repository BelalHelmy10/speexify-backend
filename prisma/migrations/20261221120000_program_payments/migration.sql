-- Programs sold in installments: the learner's program, its planned
-- payments, and the money received. Activating a program gives the learner
-- its sessions as credits from the hidden "program" package below.
-- CreateTable
CREATE TABLE "ProgramEnrollment" (
    "id" SERIAL NOT NULL,
    "userId" INTEGER NOT NULL,
    "userPackageId" INTEGER,
    "title" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'stage',
    "stageId" TEXT,
    "format" TEXT NOT NULL,
    "lessonType" "SessionType" NOT NULL,
    "minutesPerSession" INTEGER NOT NULL,
    "sessionsTotal" INTEGER NOT NULL,
    "sessionsBefore" INTEGER NOT NULL DEFAULT 0,
    "perWeek" INTEGER NOT NULL DEFAULT 2,
    "listPriceCents" INTEGER NOT NULL,
    "priceCents" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'EGP',
    "paymentsCount" INTEGER NOT NULL,
    "startDate" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "activatedAt" TIMESTAMP(3),
    "endedAt" TIMESTAMP(3),
    "notes" TEXT,
    "createdById" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProgramEnrollment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProgramInstallment" (
    "id" SERIAL NOT NULL,
    "enrollmentId" INTEGER NOT NULL,
    "number" INTEGER NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "fromSession" INTEGER NOT NULL,
    "toSession" INTEGER NOT NULL,
    "dueDate" TIMESTAMP(3) NOT NULL,
    "waivedAt" TIMESTAMP(3),
    "waivedReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProgramInstallment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProgramPayment" (
    "id" SERIAL NOT NULL,
    "enrollmentId" INTEGER NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "method" TEXT NOT NULL,
    "paidAt" TIMESTAMP(3) NOT NULL,
    "reference" TEXT,
    "note" TEXT,
    "recordedById" INTEGER,
    "voidedAt" TIMESTAMP(3),
    "voidReason" TEXT,
    "voidedById" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProgramPayment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ProgramEnrollment_userPackageId_key" ON "ProgramEnrollment"("userPackageId");

-- CreateIndex
CREATE INDEX "ProgramEnrollment_status_createdAt_idx" ON "ProgramEnrollment"("status", "createdAt");

-- CreateIndex
CREATE INDEX "ProgramEnrollment_userId_idx" ON "ProgramEnrollment"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "ProgramInstallment_enrollmentId_number_key" ON "ProgramInstallment"("enrollmentId", "number");

-- CreateIndex
CREATE INDEX "ProgramPayment_enrollmentId_paidAt_idx" ON "ProgramPayment"("enrollmentId", "paidAt");

-- AddForeignKey
ALTER TABLE "ProgramEnrollment" ADD CONSTRAINT "ProgramEnrollment_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProgramEnrollment" ADD CONSTRAINT "ProgramEnrollment_userPackageId_fkey" FOREIGN KEY ("userPackageId") REFERENCES "UserPackage"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProgramInstallment" ADD CONSTRAINT "ProgramInstallment_enrollmentId_fkey" FOREIGN KEY ("enrollmentId") REFERENCES "ProgramEnrollment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProgramPayment" ADD CONSTRAINT "ProgramPayment_enrollmentId_fkey" FOREIGN KEY ("enrollmentId") REFERENCES "ProgramEnrollment"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- The package program credits belong to. Never sold or listed.
INSERT INTO "Package" ("title", "description", "catalogKey", "active", "priceType", "audience", "updatedAt")
VALUES ('Program', 'Sessions of a program assigned by the team', 'program', false, 'CUSTOM', 'INDIVIDUAL', CURRENT_TIMESTAMP)
ON CONFLICT ("catalogKey") DO NOTHING;
