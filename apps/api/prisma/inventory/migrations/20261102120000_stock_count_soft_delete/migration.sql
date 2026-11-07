ALTER TABLE "inventory_stock_counts" ADD COLUMN "deletedAt" TIMESTAMP(3), ADD COLUMN "deletedByUserId" VARCHAR(128);
