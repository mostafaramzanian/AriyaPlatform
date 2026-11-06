-- Phase 4: soft delete on DRAFT letters (centralized Trash).
ALTER TABLE "Letter" ADD COLUMN "deletedAt" TIMESTAMP(3);
