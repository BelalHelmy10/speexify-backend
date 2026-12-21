-- Payment tracking for any package given to a learner (UserPackage): the
-- agreed price, planned payments and money received, entered by the team.
-- It replaces the program payments tables from 20261221120000, which are
-- removed only if nothing was ever entered in them (with the hidden
-- "program" package, if no learner holds it).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "ProgramEnrollment")
     AND NOT EXISTS (SELECT 1 FROM "ProgramInstallment")
     AND NOT EXISTS (SELECT 1 FROM "ProgramPayment") THEN
    DROP TABLE "ProgramPayment";
    DROP TABLE "ProgramInstallment";
    DROP TABLE "ProgramEnrollment";
    DELETE FROM "Package" p
    WHERE p."catalogKey" = 'program'
      AND NOT EXISTS (SELECT 1 FROM "UserPackage" u WHERE u."packageId" = p."id")
      AND NOT EXISTS (SELECT 1 FROM "Order" o WHERE o."packageId" = p."id");
  END IF;
END $$;

-- CreateTable
CREATE TABLE "PackageBilling" (
    "id" SERIAL NOT NULL,
    "userPackageId" INTEGER NOT NULL,
    "priceCents" INTEGER,
    "currency" TEXT NOT NULL DEFAULT 'EGP',
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PackageBilling_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PackageInstallment" (
    "id" SERIAL NOT NULL,
    "billingId" INTEGER NOT NULL,
    "dueDate" TIMESTAMP(3),
    "amountCents" INTEGER NOT NULL,
    "note" TEXT,
    "waivedAt" TIMESTAMP(3),
    "waivedReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PackageInstallment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PackagePayment" (
    "id" SERIAL NOT NULL,
    "billingId" INTEGER NOT NULL,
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

    CONSTRAINT "PackagePayment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PackageBilling_userPackageId_key" ON "PackageBilling"("userPackageId");

-- CreateIndex
CREATE INDEX "PackageInstallment_billingId_dueDate_idx" ON "PackageInstallment"("billingId", "dueDate");

-- CreateIndex
CREATE INDEX "PackagePayment_billingId_paidAt_idx" ON "PackagePayment"("billingId", "paidAt");

-- AddForeignKey
ALTER TABLE "PackageBilling" ADD CONSTRAINT "PackageBilling_userPackageId_fkey" FOREIGN KEY ("userPackageId") REFERENCES "UserPackage"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PackageInstallment" ADD CONSTRAINT "PackageInstallment_billingId_fkey" FOREIGN KEY ("billingId") REFERENCES "PackageBilling"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PackagePayment" ADD CONSTRAINT "PackagePayment_billingId_fkey" FOREIGN KEY ("billingId") REFERENCES "PackageBilling"("id") ON DELETE CASCADE ON UPDATE CASCADE;
