-- PHASE 8B (AC-COST-01) — landed cost: category catalogue, book-scoped
-- versioned policy, document lifecycle, deterministic per-receipt allocation
-- and purchase-return reversal provenance. New tables/enums only; no row
-- write, no alteration of existing objects.

CREATE TYPE "LandedCostPolicyStatus" AS ENUM ('DRAFT', 'VALIDATED', 'APPROVED', 'PUBLISHED', 'ARCHIVED');

CREATE TABLE "accounting_landed_cost_category" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL,
    "code" VARCHAR(40) NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "capitalizable" BOOLEAN NOT NULL,
    "defaultMethod" "LandedCostMethod" NOT NULL,
    "expenseAccountId" UUID,
    "taxTreatment" "LandedCostTaxTreatment" NOT NULL DEFAULT 'NONE',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "accounting_landed_cost_category_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "accounting_landed_cost_policy" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" UUID NOT NULL,
    "versionNumber" INTEGER NOT NULL,
    "status" "LandedCostPolicyStatus" NOT NULL DEFAULT 'DRAFT',
    "effectiveFrom" DATE NOT NULL,
    "effectiveTo" DATE,
    "clearingAccountId" UUID NOT NULL,
    "cogsAdjustmentAccountId" UUID,
    "createdBy" TEXT NOT NULL,
    "validatedBy" TEXT,
    "approvedBy" TEXT,
    "publishedBy" TEXT,
    "publishedAt" TIMESTAMPTZ(6),
    "changeReason" TEXT,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "accounting_landed_cost_policy_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "accounting_landed_cost_document" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" UUID NOT NULL,
    "documentNumber" VARCHAR(60) NOT NULL,
    "supplierRef" TEXT,
    "apInvoiceId" UUID,
    "apInvoiceLineId" UUID,
    "purchaseDocumentId" UUID,
    "businessDate" DATE NOT NULL,
    "currencyCode" VARCHAR(8) NOT NULL,
    "status" "LandedCostDocumentStatus" NOT NULL DEFAULT 'DRAFT',
    "policyVersionId" UUID,
    "policyVersionNumber" INTEGER,
    "totalAmount" DECIMAL(20,4) NOT NULL DEFAULT 0,
    "capitalizableAmount" DECIMAL(20,4) NOT NULL DEFAULT 0,
    "expenseAmount" DECIMAL(20,4) NOT NULL DEFAULT 0,
    "postedEntryId" UUID,
    "createdBy" TEXT NOT NULL,
    "submittedBy" TEXT,
    "submittedAt" TIMESTAMPTZ(6),
    "validatedBy" TEXT,
    "validatedAt" TIMESTAMPTZ(6),
    "approvedBy" TEXT,
    "approvedAt" TIMESTAMPTZ(6),
    "postedBy" TEXT,
    "postedAt" TIMESTAMPTZ(6),
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "accounting_landed_cost_document_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "accounting_landed_cost_line" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL,
    "documentId" UUID NOT NULL,
    "categoryId" UUID NOT NULL,
    "categoryCode" VARCHAR(40) NOT NULL,
    "description" TEXT,
    "amount" DECIMAL(20,4) NOT NULL,
    "capitalizable" BOOLEAN NOT NULL,
    "method" "LandedCostMethod" NOT NULL,
    "expenseAccountId" UUID,

    CONSTRAINT "accounting_landed_cost_line_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "accounting_landed_cost_allocation" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL,
    "documentId" UUID NOT NULL,
    "lineId" UUID NOT NULL,
    "bookId" UUID NOT NULL,
    "receiptMovementId" UUID NOT NULL,
    "layerId" UUID,
    "itemId" UUID NOT NULL,
    "warehouseId" UUID NOT NULL,
    "basis" DECIMAL(20,6) NOT NULL,
    "denominator" DECIMAL(20,6) NOT NULL,
    "allocatedAmount" DECIMAL(20,4) NOT NULL,
    "inventoryAmount" DECIMAL(20,4) NOT NULL,
    "cogsAmount" DECIMAL(20,4) NOT NULL,
    "reversedAmount" DECIMAL(20,4) NOT NULL DEFAULT 0,
    "journalEntryId" UUID,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "accounting_landed_cost_allocation_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "accounting_landed_cost_reversal" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" UUID NOT NULL,
    "allocationId" UUID NOT NULL,
    "documentId" UUID NOT NULL,
    "returnMovementId" UUID NOT NULL,
    "quantity" DECIMAL(18,4) NOT NULL,
    "amount" DECIMAL(20,4) NOT NULL,
    "journalEntryId" UUID,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "accounting_landed_cost_reversal_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "accounting_landed_cost_category_tenantId_code_key" ON "accounting_landed_cost_category"("tenantId", "code");

CREATE INDEX "accounting_landed_cost_policy_tenantId_bookId_status_effect_idx" ON "accounting_landed_cost_policy"("tenantId", "bookId", "status", "effectiveFrom");

CREATE UNIQUE INDEX "accounting_landed_cost_policy_tenantId_bookId_versionNumber_key" ON "accounting_landed_cost_policy"("tenantId", "bookId", "versionNumber");

CREATE INDEX "accounting_landed_cost_document_tenantId_bookId_status_idx" ON "accounting_landed_cost_document"("tenantId", "bookId", "status");

CREATE UNIQUE INDEX "accounting_landed_cost_document_tenantId_bookId_documentNum_key" ON "accounting_landed_cost_document"("tenantId", "bookId", "documentNumber");

CREATE INDEX "accounting_landed_cost_line_tenantId_documentId_idx" ON "accounting_landed_cost_line"("tenantId", "documentId");

CREATE INDEX "accounting_landed_cost_allocation_tenantId_bookId_idx" ON "accounting_landed_cost_allocation"("tenantId", "bookId");

CREATE INDEX "accounting_landed_cost_allocation_tenantId_receiptMovementI_idx" ON "accounting_landed_cost_allocation"("tenantId", "receiptMovementId");

CREATE UNIQUE INDEX "accounting_landed_cost_allocation_tenantId_lineId_receiptMo_key" ON "accounting_landed_cost_allocation"("tenantId", "lineId", "receiptMovementId");

CREATE INDEX "accounting_landed_cost_reversal_tenantId_bookId_idx" ON "accounting_landed_cost_reversal"("tenantId", "bookId");

CREATE UNIQUE INDEX "accounting_landed_cost_reversal_tenantId_allocationId_retur_key" ON "accounting_landed_cost_reversal"("tenantId", "allocationId", "returnMovementId");

ALTER TABLE "accounting_landed_cost_line" ADD CONSTRAINT "accounting_landed_cost_line_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "accounting_landed_cost_document"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "accounting_landed_cost_line" ADD CONSTRAINT "accounting_landed_cost_line_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "accounting_landed_cost_category"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "accounting_landed_cost_allocation" ADD CONSTRAINT "accounting_landed_cost_allocation_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "accounting_landed_cost_document"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "accounting_landed_cost_allocation" ADD CONSTRAINT "accounting_landed_cost_allocation_lineId_fkey" FOREIGN KEY ("lineId") REFERENCES "accounting_landed_cost_line"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "accounting_landed_cost_reversal" ADD CONSTRAINT "accounting_landed_cost_reversal_allocationId_fkey" FOREIGN KEY ("allocationId") REFERENCES "accounting_landed_cost_allocation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "accounting_landed_cost_reversal" ADD CONSTRAINT "accounting_landed_cost_reversal_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "accounting_landed_cost_document"("id") ON DELETE RESTRICT ON UPDATE CASCADE;