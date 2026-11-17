-- PHASE 8 — INVENTORY VALUATION & COST ACCOUNTING (FL-034).
-- Additive only: new tables/indexes, one nullable column on
-- accounting_ap_invoice_line (opaque commerce purchaseLineId), and two
-- ApprovalSubjectType values via the required IF NOT EXISTS form.

CREATE TYPE "InventoryValuationMethod" AS ENUM ('FIFO', 'WEIGHTED_AVERAGE');

CREATE TYPE "AccountingInventoryPolicyStatus" AS ENUM ('DRAFT', 'VALIDATED', 'APPROVED', 'PUBLISHED', 'ARCHIVED');

CREATE TYPE "InventoryValuationRunStatus" AS ENUM ('DRAFT', 'CALCULATED', 'VALIDATED', 'APPROVED', 'POSTED', 'REVERSED');

CREATE TYPE "InventoryCostSource" AS ENUM ('COMMERCE_PRICE', 'MANUAL_OVERRIDE', 'RULE_COMPUTED');

CREATE TYPE "GrniAccrualStatus" AS ENUM ('ACCRUED', 'CLEARED');

ALTER TYPE "ApprovalSubjectType" ADD VALUE IF NOT EXISTS 'INV_POLICY';

ALTER TYPE "ApprovalSubjectType" ADD VALUE IF NOT EXISTS 'INV_VALUATION_RUN';

ALTER TABLE "accounting_ap_invoice_line" ADD COLUMN     "purchase_line_id" UUID;

CREATE TABLE "accounting_inventory_policy" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" UUID NOT NULL,
    "versionNumber" INTEGER NOT NULL,
    "status" "AccountingInventoryPolicyStatus" NOT NULL DEFAULT 'DRAFT',
    "effectiveFrom" DATE NOT NULL,
    "effectiveTo" DATE,
    "method" "InventoryValuationMethod" NOT NULL,
    "inventoryAccountId" UUID NOT NULL,
    "grniAccountId" UUID NOT NULL,
    "cogsAccountId" UUID NOT NULL,
    "writeOffAccountId" UUID NOT NULL,
    "purchaseVarianceAccountId" UUID,
    "createdBy" TEXT NOT NULL,
    "validatedBy" TEXT,
    "approvedBy" TEXT,
    "publishedBy" TEXT,
    "publishedAt" TIMESTAMPTZ(6),
    "changeReason" TEXT,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "accounting_inventory_policy_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "accounting_inventory_valuation_run" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" UUID NOT NULL,
    "periodId" UUID NOT NULL,
    "businessDate" DATE NOT NULL,
    "status" "InventoryValuationRunStatus" NOT NULL DEFAULT 'DRAFT',
    "movementCount" INTEGER NOT NULL DEFAULT 0,
    "totalValue" DECIMAL(20,4) NOT NULL DEFAULT 0,
    "journalId" UUID,
    "posted_entry_id" UUID,
    "reversalEntryId" UUID,
    "reversalReason" TEXT,
    "idempotency_key" TEXT,
    "createdBy" TEXT NOT NULL,
    "calculatedBy" TEXT,
    "validatedBy" TEXT,
    "approvedBy" TEXT,
    "postedBy" TEXT,
    "reversedBy" TEXT,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "accounting_inventory_valuation_run_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "accounting_inventory_valuation_run_line" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL,
    "runId" UUID NOT NULL,
    "bookId" UUID NOT NULL,
    "movementId" UUID NOT NULL,
    "kind" VARCHAR(32) NOT NULL,
    "sourceType" VARCHAR(64) NOT NULL,
    "sourceId" VARCHAR(64) NOT NULL,
    "itemId" UUID NOT NULL,
    "warehouseId" UUID NOT NULL,
    "baseQuantity" DECIMAL(18,4) NOT NULL,
    "unitCost" DECIMAL(20,4) NOT NULL,
    "totalCost" DECIMAL(20,4) NOT NULL,
    "costSource" "InventoryCostSource" NOT NULL,
    "priced" BOOLEAN NOT NULL DEFAULT true,
    "layerId" UUID,
    "grniAccrualId" UUID,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "accounting_inventory_valuation_run_line_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "accounting_inventory_cost_layer" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" UUID NOT NULL,
    "itemId" UUID NOT NULL,
    "warehouseId" UUID NOT NULL,
    "sourceMovementId" UUID NOT NULL,
    "sourceType" VARCHAR(64) NOT NULL,
    "sourceId" VARCHAR(64) NOT NULL,
    "quantityReceived" DECIMAL(18,4) NOT NULL,
    "quantityRemaining" DECIMAL(18,4) NOT NULL,
    "unitCost" DECIMAL(20,4) NOT NULL,
    "businessDate" DATE NOT NULL,
    "runId" UUID NOT NULL,
    "policyVersionId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "accounting_inventory_cost_layer_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "accounting_inventory_cost_consumption" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL,
    "layerId" UUID NOT NULL,
    "issueMovementId" UUID NOT NULL,
    "quantity" DECIMAL(18,4) NOT NULL,
    "unitCost" DECIMAL(20,4) NOT NULL,
    "totalCost" DECIMAL(20,4) NOT NULL,
    "runId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "accounting_inventory_cost_consumption_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "accounting_inventory_valuation_balance" (
    "tenantId" TEXT NOT NULL,
    "bookId" UUID NOT NULL,
    "itemId" UUID NOT NULL,
    "warehouseId" UUID NOT NULL,
    "quantity" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "value" DECIMAL(20,4) NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "accounting_inventory_valuation_balance_pkey" PRIMARY KEY ("tenantId","bookId","itemId","warehouseId")
);

CREATE TABLE "accounting_grni_accrual" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" UUID NOT NULL,
    "receiptLineId" UUID NOT NULL,
    "purchaseLineId" UUID NOT NULL,
    "purchaseDocumentId" UUID NOT NULL,
    "itemId" UUID NOT NULL,
    "warehouseId" UUID,
    "supplierRef" TEXT,
    "quantity" DECIMAL(18,4) NOT NULL,
    "unitCost" DECIMAL(20,4) NOT NULL,
    "accruedAmount" DECIMAL(20,4) NOT NULL,
    "status" "GrniAccrualStatus" NOT NULL DEFAULT 'ACCRUED',
    "accrualRunId" UUID NOT NULL,
    "accrualEntryId" UUID,
    "clearedByInvoiceId" UUID,
    "clearedByInvoiceLineId" UUID,
    "clearedEntryId" UUID,
    "clearedAt" TIMESTAMPTZ(6),
    "clearedAmount" DECIMAL(20,4),
    "priceVarianceAmount" DECIMAL(20,4),
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "accounting_grni_accrual_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "accounting_inventory_policy_tenantId_bookId_status_effectiv_idx" ON "accounting_inventory_policy"("tenantId", "bookId", "status", "effectiveFrom");

CREATE UNIQUE INDEX "accounting_inventory_policy_tenantId_bookId_versionNumber_key" ON "accounting_inventory_policy"("tenantId", "bookId", "versionNumber");

CREATE INDEX "accounting_inventory_valuation_run_tenantId_bookId_status_idx" ON "accounting_inventory_valuation_run"("tenantId", "bookId", "status");

CREATE INDEX "accounting_inventory_valuation_run_tenantId_bookId_periodId_idx" ON "accounting_inventory_valuation_run"("tenantId", "bookId", "periodId");

CREATE INDEX "accounting_inventory_valuation_run_line_tenantId_bookId_ite_idx" ON "accounting_inventory_valuation_run_line"("tenantId", "bookId", "itemId");

CREATE UNIQUE INDEX "accounting_inventory_valuation_run_line_tenantId_bookId_mov_key" ON "accounting_inventory_valuation_run_line"("tenantId", "bookId", "movementId");

CREATE INDEX "accounting_inventory_cost_layer_fifo_idx" ON "accounting_inventory_cost_layer"("tenantId", "bookId", "itemId", "warehouseId", "businessDate", "createdAt");

CREATE INDEX "accounting_inventory_cost_layer_open_idx" ON "accounting_inventory_cost_layer"("tenantId", "bookId", "itemId", "warehouseId", "quantityRemaining");

CREATE UNIQUE INDEX "accounting_inventory_cost_layer_tenantId_bookId_sourceMovem_key" ON "accounting_inventory_cost_layer"("tenantId", "bookId", "sourceMovementId");

CREATE INDEX "accounting_inventory_cost_consumption_tenantId_issueMovemen_idx" ON "accounting_inventory_cost_consumption"("tenantId", "issueMovementId");

CREATE UNIQUE INDEX "accounting_inventory_cost_consumption_tenantId_layerId_issu_key" ON "accounting_inventory_cost_consumption"("tenantId", "layerId", "issueMovementId");

CREATE INDEX "accounting_grni_accrual_tenantId_bookId_status_idx" ON "accounting_grni_accrual"("tenantId", "bookId", "status");

CREATE INDEX "accounting_grni_accrual_tenantId_bookId_purchaseLineId_idx" ON "accounting_grni_accrual"("tenantId", "bookId", "purchaseLineId");

CREATE INDEX "accounting_grni_accrual_tenantId_bookId_purchaseDocumentId_idx" ON "accounting_grni_accrual"("tenantId", "bookId", "purchaseDocumentId");

CREATE UNIQUE INDEX "accounting_grni_accrual_tenantId_bookId_receiptLineId_key" ON "accounting_grni_accrual"("tenantId", "bookId", "receiptLineId");
