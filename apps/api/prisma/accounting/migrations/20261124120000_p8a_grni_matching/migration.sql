-- PHASE 8A — AC-INT-10: cumulative GRNI↔AP invoice-line matching.
-- One new table, two new columns, one enum member via the guarded
-- ADD VALUE IF NOT EXISTS pattern; no row write, no alteration of
-- existing constraints or data.

ALTER TYPE "GrniAccrualStatus" ADD VALUE IF NOT EXISTS 'PARTIALLY_MATCHED';

ALTER TABLE "accounting_grni_accrual"
  ADD COLUMN IF NOT EXISTS "matchedQuantity" DECIMAL(18,4) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "matchedInvoiceAmount" DECIMAL(20,4) NOT NULL DEFAULT 0;

CREATE TABLE "accounting_grni_match" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenantId" TEXT NOT NULL,
    "bookId" UUID NOT NULL,
    "grniAccrualId" UUID NOT NULL,
    "apInvoiceId" UUID NOT NULL,
    "apInvoiceLineId" UUID NOT NULL,
    "quantity" DECIMAL(18,4) NOT NULL,
    "invoiceAmount" DECIMAL(20,4) NOT NULL,
    "accrualAmount" DECIMAL(20,4) NOT NULL,
    "varianceAmount" DECIMAL(20,4) NOT NULL,
    "varianceEntryId" UUID,
    "matchedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "accounting_grni_match_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "accounting_grni_match_accrual_fkey" FOREIGN KEY ("grniAccrualId")
      REFERENCES "accounting_grni_accrual" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "accounting_grni_match_line_accrual_key" ON "accounting_grni_match" ("tenantId", "bookId", "apInvoiceLineId", "grniAccrualId");
CREATE INDEX "accounting_grni_match_accrual_idx" ON "accounting_grni_match" ("tenantId", "bookId", "grniAccrualId");
CREATE INDEX "accounting_grni_match_invoice_idx" ON "accounting_grni_match" ("tenantId", "bookId", "apInvoiceId");
