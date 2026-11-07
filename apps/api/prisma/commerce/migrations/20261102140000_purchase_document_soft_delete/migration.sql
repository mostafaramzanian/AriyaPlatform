ALTER TABLE "PurchaseDocument" ADD COLUMN "deleted_at" TIMESTAMPTZ(6), ADD COLUMN "deleted_by_user_id" TEXT;
