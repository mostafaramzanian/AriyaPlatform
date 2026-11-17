-- CreateEnum
CREATE TYPE "FixedAssetStatus" AS ENUM ('REGISTERED', 'IN_SERVICE', 'DISPOSED');

-- CreateEnum
CREATE TYPE "FixedAssetBookStatus" AS ENUM ('DRAFT', 'CAPITALIZED', 'DEPRECIATING', 'FULLY_DEPRECIATED', 'DISPOSED');

-- CreateEnum
CREATE TYPE "DepreciationMethod" AS ENUM ('STRAIGHT_LINE', 'DECLINING_BALANCE');

-- CreateEnum
CREATE TYPE "DepreciationRunStatus" AS ENUM ('DRAFT', 'CALCULATED', 'VALIDATED', 'APPROVED', 'POSTED', 'REVERSED');

-- CreateEnum
CREATE TYPE "FixedAssetEventKind" AS ENUM ('ACQUISITION', 'TRANSFER', 'IMPAIRMENT', 'REVALUATION', 'DISPOSAL');

-- CreateEnum
CREATE TYPE "FixedAssetEventStatus" AS ENUM ('DRAFT', 'APPROVED', 'POSTED', 'RECORDED', 'CANCELLED');

-- CreateTable
CREATE TABLE "accounting_fixed_asset_category" (
    "id" UUID NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "accounting_fixed_asset_category_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "accounting_fixed_asset" (
    "id" UUID NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "asset_number" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "category_id" UUID,
    "serial_number" TEXT,
    "location" TEXT,
    "custodian_ref" TEXT,
    "cost_center_value_id" UUID,
    "status" "FixedAssetStatus" NOT NULL DEFAULT 'REGISTERED',
    "in_service_date" DATE,
    "created_by" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "accounting_fixed_asset_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "accounting_fixed_asset_book" (
    "id" UUID NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "asset_id" UUID NOT NULL,
    "book_id" UUID NOT NULL,
    "status" "FixedAssetBookStatus" NOT NULL DEFAULT 'DRAFT',
    "asset_account_id" UUID NOT NULL,
    "accum_dep_account_id" UUID NOT NULL,
    "dep_expense_account_id" UUID NOT NULL,
    "clearing_account_id" UUID NOT NULL,
    "source_ap_invoice_id" UUID,
    "acquisition_cost" DECIMAL(20,4) NOT NULL,
    "residual_value" DECIMAL(20,4) NOT NULL,
    "useful_life_months" INTEGER NOT NULL,
    "method" "DepreciationMethod" NOT NULL DEFAULT 'STRAIGHT_LINE',
    "declining_factor" DECIMAL(6,4) NOT NULL DEFAULT 2,
    "in_service_date" DATE NOT NULL,
    "accumulated_depreciation" DECIMAL(20,4) NOT NULL DEFAULT 0,
    "impairment_total" DECIMAL(20,4) NOT NULL DEFAULT 0,
    "revaluation_total" DECIMAL(20,4) NOT NULL DEFAULT 0,
    "acquisition_entry_id" UUID,
    "disposed_at" TIMESTAMPTZ(6),
    "created_by" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "accounting_fixed_asset_book_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "accounting_fixed_asset_depreciation_run" (
    "id" UUID NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "book_id" UUID NOT NULL,
    "period_id" UUID NOT NULL,
    "business_date" DATE NOT NULL,
    "status" "DepreciationRunStatus" NOT NULL DEFAULT 'DRAFT',
    "total_amount" DECIMAL(20,4) NOT NULL DEFAULT 0,
    "idempotency_key" TEXT,
    "journal_id" UUID,
    "posted_entry_id" UUID,
    "reversal_entry_id" UUID,
    "calculated_by" TEXT,
    "validated_by" TEXT,
    "approved_by" TEXT,
    "posted_by" TEXT,
    "reversed_by" TEXT,
    "created_by" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "accounting_fixed_asset_depreciation_run_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "accounting_fixed_asset_depreciation_line" (
    "id" UUID NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "run_id" UUID NOT NULL,
    "asset_book_id" UUID NOT NULL,
    "asset_number" TEXT NOT NULL,
    "method" "DepreciationMethod" NOT NULL,
    "amount" DECIMAL(20,4) NOT NULL,
    "basis_before" DECIMAL(20,4) NOT NULL,
    "accum_before" DECIMAL(20,4) NOT NULL,
    "accum_after" DECIMAL(20,4) NOT NULL,
    "remaining_after" DECIMAL(20,4) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "accounting_fixed_asset_depreciation_line_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "accounting_fixed_asset_event" (
    "id" UUID NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "asset_id" UUID NOT NULL,
    "book_id" UUID,
    "asset_book_id" UUID,
    "kind" "FixedAssetEventKind" NOT NULL,
    "status" "FixedAssetEventStatus" NOT NULL DEFAULT 'DRAFT',
    "payload" JSONB,
    "idempotency_key" TEXT,
    "posted_entry_id" UUID,
    "prepared_by" TEXT NOT NULL,
    "approved_by" TEXT,
    "posted_by" TEXT,
    "reason" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "accounting_fixed_asset_event_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "accounting_fixed_asset_category_tenant_id_code_key" ON "accounting_fixed_asset_category"("tenant_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "accounting_fixed_asset_category_tenant_id_id_key" ON "accounting_fixed_asset_category"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "accounting_fixed_asset_tenant_id_status_idx" ON "accounting_fixed_asset"("tenant_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "accounting_fixed_asset_tenant_id_asset_number_key" ON "accounting_fixed_asset"("tenant_id", "asset_number");

-- CreateIndex
CREATE UNIQUE INDEX "accounting_fixed_asset_tenant_id_id_key" ON "accounting_fixed_asset"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "accounting_fixed_asset_book_tenant_id_book_id_status_idx" ON "accounting_fixed_asset_book"("tenant_id", "book_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "accounting_fixed_asset_book_tenant_id_asset_id_book_id_key" ON "accounting_fixed_asset_book"("tenant_id", "asset_id", "book_id");

-- CreateIndex
CREATE UNIQUE INDEX "accounting_fixed_asset_book_tenant_id_id_key" ON "accounting_fixed_asset_book"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "accounting_fixed_asset_depreciation_run_tenant_id_book_id_s_idx" ON "accounting_fixed_asset_depreciation_run"("tenant_id", "book_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "accounting_fixed_asset_depreciation_run_tenant_id_book_id_p_key" ON "accounting_fixed_asset_depreciation_run"("tenant_id", "book_id", "period_id");

-- CreateIndex
CREATE UNIQUE INDEX "accounting_fixed_asset_depreciation_run_tenant_id_id_key" ON "accounting_fixed_asset_depreciation_run"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "accounting_fixed_asset_depreciation_line_tenant_id_asset_bo_idx" ON "accounting_fixed_asset_depreciation_line"("tenant_id", "asset_book_id");

-- CreateIndex
CREATE UNIQUE INDEX "accounting_fixed_asset_depreciation_line_tenant_id_run_id_a_key" ON "accounting_fixed_asset_depreciation_line"("tenant_id", "run_id", "asset_book_id");

-- CreateIndex
CREATE INDEX "accounting_fixed_asset_event_tenant_id_asset_id_idx" ON "accounting_fixed_asset_event"("tenant_id", "asset_id");

-- CreateIndex
CREATE INDEX "accounting_fixed_asset_event_tenant_id_book_id_status_idx" ON "accounting_fixed_asset_event"("tenant_id", "book_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "accounting_fixed_asset_event_tenant_id_id_key" ON "accounting_fixed_asset_event"("tenant_id", "id");

-- AddForeignKey
ALTER TABLE "accounting_fixed_asset" ADD CONSTRAINT "accounting_fixed_asset_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "accounting_fixed_asset_category"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "accounting_fixed_asset_book" ADD CONSTRAINT "accounting_fixed_asset_book_asset_id_fkey" FOREIGN KEY ("asset_id") REFERENCES "accounting_fixed_asset"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "accounting_fixed_asset_depreciation_line" ADD CONSTRAINT "accounting_fa_dep_line_run_fkey" FOREIGN KEY ("tenant_id", "run_id") REFERENCES "accounting_fixed_asset_depreciation_run"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "accounting_fixed_asset_depreciation_line" ADD CONSTRAINT "accounting_fixed_asset_depreciation_line_asset_book_id_fkey" FOREIGN KEY ("asset_book_id") REFERENCES "accounting_fixed_asset_book"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "accounting_fixed_asset_event" ADD CONSTRAINT "accounting_fixed_asset_event_asset_id_fkey" FOREIGN KEY ("asset_id") REFERENCES "accounting_fixed_asset"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AlterEnum — fixed-asset approval subjects (Phase 7B)
ALTER TYPE "ApprovalSubjectType" ADD VALUE IF NOT EXISTS 'FA_EVENT';
ALTER TYPE "ApprovalSubjectType" ADD VALUE IF NOT EXISTS 'FA_DEPRECIATION_RUN';
