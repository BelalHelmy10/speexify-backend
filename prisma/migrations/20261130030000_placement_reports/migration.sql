-- CreateTable
CREATE TABLE "PlacementReport" (
    "id" SERIAL NOT NULL,
    "learnerId" INTEGER NOT NULL,
    "authorId" INTEGER,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "band" TEXT NOT NULL,
    "content" JSONB NOT NULL,
    "publishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PlacementReport_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PlacementReport_learnerId_status_publishedAt_idx" ON "PlacementReport"("learnerId", "status", "publishedAt");

-- CreateIndex
CREATE INDEX "PlacementReport_authorId_idx" ON "PlacementReport"("authorId");

-- AddForeignKey
ALTER TABLE "PlacementReport" ADD CONSTRAINT "PlacementReport_learnerId_fkey" FOREIGN KEY ("learnerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlacementReport" ADD CONSTRAINT "PlacementReport_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
