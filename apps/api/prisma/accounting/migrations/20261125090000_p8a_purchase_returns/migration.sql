-- PHASE 8A: purchase returns — cumulative returned counters on the GRNI
-- register, the RETURNED enum member, the per-book financial return effect
-- register, and the supplier credit-note register. Additive only.

ALTER TYPE "GrniAccrualStatus" ADD VALUE IF NOT EXISTS 'RETURNED';

ALTER TABLE "accounting_grni_accrual"
  ADD COLUMN IF NOT EXISTS "returnedQuantity" DECIMAL(18,4) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "returnedAmount" DECIMAL(20,4) NOT NULL DEFAULT 0;

ALTER TABLE "accounting_inventory_policy"
  ADD COLUMN IF NOT EXISTS "supplierClaimAccountId" UUID;

CREATE TABLE "accounting_purchase_return" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenantId" TEXT NOT NULL,
    "bookId" UUID NOT NULL,
    "sourceMovementId" UUID NOT NULL,
    "receiptMovementId" UUID,
    "itemId" UUID NOT NULL,
    "warehouseId" UUID,
    "quantity" DECIMAL(18,4) NOT NULL,
    "unitCost" DECIMAL(20,4) NOT NULL,
    "amount" DECIMAL(20,4) NOT NULL,
    "grniAccrualId" UUID,
    "apInvoiceId" UUID,
    "apInvoiceLineId" UUID,
    "creditNoteId" UUID,
    "status" TEXT NOT NULL,
    "entryId" UUID,
    "supplierRef" TEXT,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "accounting_purchase_return_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "accounting_purchase_return_source_key" ON "accounting_purchase_return" ("tenantId", "bookId", "sourceMovementId");
CREATE INDEX "accounting_purchase_return_accrual_idx" ON "accounting_purchase_return" ("tenantId", "bookId", "grniAccrualId");
CREATE INDEX "accounting_purchase_return_invoice_idx" ON "accounting_purchase_return" ("tenantId", "bookId", "apInvoiceId");

CREATE TABLE "accounting_ap_credit_note" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenantId" TEXT NOT NULL,
    "bookId" UUID NOT NULL,
    "apInvoiceId" UUID NOT NULL,
    "apInvoiceLineId" UUID NOT NULL,
    "purchaseReturnId" UUID,
    "returnMovementId" UUID,
    "amount" DECIMAL(20,4) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'POSTED',
    "postedEntryId" UUID,
    "supplierRef" TEXT,
    "receivedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "accounting_ap_credit_note_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "accounting_ap_credit_note_return_key" ON "accounting_ap_credit_note" ("tenantId", "bookId", "returnMovementId");
CREATE INDEX "accounting_ap_credit_note_invoice_idx" ON "accounting_ap_credit_note" ("tenantId", "bookId", "apInvoiceId");
