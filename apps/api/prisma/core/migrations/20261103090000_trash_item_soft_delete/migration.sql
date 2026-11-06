-- Phase 4: centralized Recycle Bin registry + soft delete on eligible entities.
CREATE TABLE "TrashItem" (
  "id" TEXT NOT NULL,
  "entityType" TEXT NOT NULL,
  "entityId" TEXT NOT NULL,
  "tenantId" TEXT,
  "title" TEXT NOT NULL,
  "deletedById" TEXT NOT NULL,
  "reason" TEXT,
  "deletedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "purgedAt" TIMESTAMP(3),
  CONSTRAINT "TrashItem_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "TrashItem_entityType_entityId_key" ON "TrashItem"("entityType", "entityId");
CREATE INDEX "TrashItem_tenantId_deletedAt_idx" ON "TrashItem"("tenantId", "deletedAt" DESC);
CREATE INDEX "TrashItem_purgedAt_deletedAt_idx" ON "TrashItem"("purgedAt", "deletedAt");
ALTER TABLE "Survey" ADD COLUMN "deletedAt" TIMESTAMP(3);
ALTER TABLE "Reminder" ADD COLUMN "deletedAt" TIMESTAMP(3);
