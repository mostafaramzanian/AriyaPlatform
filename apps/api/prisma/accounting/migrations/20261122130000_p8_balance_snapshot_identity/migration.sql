ALTER TABLE "accounting_inventory_valuation_run_line" ALTER COLUMN "movementId" DROP NOT NULL;

ALTER TABLE "accounting_inventory_valuation_run_line" ADD CONSTRAINT "inventory_run_line_real_movement_ck" CHECK (
  "movementId" IS NOT NULL OR ("kind" = 'BALANCE_SNAPSHOT' AND "sourceType" = 'VALUATION_BALANCE')
);

CREATE UNIQUE INDEX "inventory_run_snapshot_scope_key" ON "accounting_inventory_valuation_run_line" ("tenantId", "bookId", "runId", "itemId", "warehouseId") WHERE "kind" = 'BALANCE_SNAPSHOT';
