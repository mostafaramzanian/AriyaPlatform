-- Phase 8C — cost allocation (ADR-0009). Additive only: two enum values,
-- four new tables, one partial unique index (the live-claim rule of D6).

ALTER TYPE "ApprovalSubjectType" ADD VALUE IF NOT EXISTS 'COST_ALLOCATION_POLICY';
ALTER TYPE "ApprovalSubjectType" ADD VALUE IF NOT EXISTS 'COST_ALLOCATION_RUN';

CREATE TYPE "CostAllocationDriver" AS ENUM ('FIXED_PERCENTAGE', 'EXPLICIT_WEIGHT');
CREATE TYPE "CostAllocationPolicyStatus" AS ENUM ('DRAFT', 'ACTIVE', 'ARCHIVED');
CREATE TYPE "CostAllocationRunStatus" AS ENUM ('DRAFT', 'CALCULATED', 'VALIDATED', 'APPROVED', 'POSTED', 'REVERSED');

CREATE TABLE "accounting_cost_allocation_policy" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" TEXT NOT NULL,
  "bookId" UUID NOT NULL,
  "name" VARCHAR(200) NOT NULL,
  "journal_code" VARCHAR(32) NOT NULL,
  "source_accounts" TEXT[] NOT NULL,
  "source_level_identity_id" UUID NOT NULL,
  "source_value_id" UUID,
  "target_level_identity_id" UUID NOT NULL,
  "driver" "CostAllocationDriver" NOT NULL,
  "status" "CostAllocationPolicyStatus" NOT NULL DEFAULT 'DRAFT',
  "version" INTEGER NOT NULL DEFAULT 1,
  "notes" VARCHAR(500),
  "prepared_by_user_id" TEXT NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "accounting_cost_allocation_policy_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "accounting_cost_allocation_policy_target" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" TEXT NOT NULL,
  "policyId" UUID NOT NULL,
  "target_value_id" UUID NOT NULL,
  "weight" DECIMAL(20,6) NOT NULL,
  CONSTRAINT "accounting_cost_allocation_policy_target_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "accounting_cost_allocation_policy_target_policyId_fkey" FOREIGN KEY ("policyId") REFERENCES "accounting_cost_allocation_policy"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "accounting_cost_allocation_run" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" TEXT NOT NULL,
  "bookId" UUID NOT NULL,
  "policyId" UUID NOT NULL,
  "periodId" UUID NOT NULL,
  "business_date" DATE NOT NULL,
  "status" "CostAllocationRunStatus" NOT NULL DEFAULT 'DRAFT',
  "pool_amount" DECIMAL(20,4),
  "journal_entry_id" UUID,
  "reversal_entry_id" UUID,
  "reversal_of_run_id" UUID,
  "reversal_reason" VARCHAR(500),
  "calculated_by_user_id" TEXT,
  "approved_by_user_id" TEXT,
  "posted_by_user_id" TEXT,
  "posted_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "accounting_cost_allocation_run_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "accounting_cost_allocation_run_policyId_fkey" FOREIGN KEY ("policyId") REFERENCES "accounting_cost_allocation_policy"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE TABLE "accounting_cost_allocation_run_claim" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" TEXT NOT NULL,
  "run_id" UUID NOT NULL,
  "pool_key" UUID NOT NULL,
  "source_line_id" UUID NOT NULL,
  "amount" DECIMAL(20,4) NOT NULL,
  "released" BOOLEAN NOT NULL DEFAULT false,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "accounting_cost_allocation_run_claim_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "accounting_cost_allocation_run_claim_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "accounting_cost_allocation_run"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "accounting_cost_allocation_run_line" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" TEXT NOT NULL,
  "run_id" UUID NOT NULL,
  "source_line_id" UUID NOT NULL,
  "account_identity_id" UUID NOT NULL,
  "target_value_id" UUID NOT NULL,
  "weight" DECIMAL(20,6) NOT NULL,
  "amount" DECIMAL(20,4) NOT NULL,
  CONSTRAINT "accounting_cost_allocation_run_line_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "accounting_cost_allocation_run_line_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "accounting_cost_allocation_run"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "accounting_cost_allocation_policy_tenantId_bookId_name_version_key" ON "accounting_cost_allocation_policy" ("tenantId", "bookId", "name", "version");
CREATE INDEX "accounting_cost_allocation_policy_tenantId_bookId_status_idx" ON "accounting_cost_allocation_policy" ("tenantId", "bookId", "status");
CREATE UNIQUE INDEX "accounting_cost_allocation_policy_target_tenantId_policyId_target_value_key" ON "accounting_cost_allocation_policy_target" ("tenantId", "policyId", "target_value_id");
CREATE INDEX "accounting_cost_allocation_run_tenantId_bookId_status_idx" ON "accounting_cost_allocation_run" ("tenantId", "bookId", "status");
CREATE INDEX "accounting_cost_allocation_run_tenantId_reversal_of_run_id_idx" ON "accounting_cost_allocation_run" ("tenantId", "reversal_of_run_id");
CREATE INDEX "accounting_cost_allocation_run_claim_tenantId_run_id_idx" ON "accounting_cost_allocation_run_claim" ("tenantId", "run_id");
-- ADR-0009 D6: a posted source line enters a pool at most once while its claim
-- is live; reversal flips `released` and frees it for a corrective run.
CREATE UNIQUE INDEX "cost_allocation_live_claim_key" ON "accounting_cost_allocation_run_claim" ("tenantId", "source_line_id", "pool_key") WHERE NOT "released";
CREATE UNIQUE INDEX "accounting_cost_allocation_run_line_tenantId_run_id_source_target_key" ON "accounting_cost_allocation_run_line" ("tenantId", "run_id", "source_line_id", "target_value_id");
CREATE INDEX "accounting_cost_allocation_run_line_tenantId_run_id_idx" ON "accounting_cost_allocation_run_line" ("tenantId", "run_id");
