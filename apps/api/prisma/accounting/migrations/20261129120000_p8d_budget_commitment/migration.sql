-- Phase 8D / WP-09 — Budget & Commitment Controls (ADR-0010). Additive only:
-- eleven new tables. Budget reservation never creates journal rows (D2);
-- availability is reserved atomically with SELECT ... FOR UPDATE on the
-- budget line row (D7); (tenantId, bookId, idempotencyKey) is the replay key
-- (D6). No distributed transaction — the durable record is the commitment row
-- itself.

CREATE TABLE "accounting_budget_plan" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" TEXT NOT NULL,
  "book_id" UUID NOT NULL,
  "fiscal_year_id" UUID NOT NULL,
  "name" VARCHAR(200) NOT NULL,
  "status" VARCHAR(24) NOT NULL DEFAULT 'DRAFT',
  "current_version_id" UUID,
  "currency_code" VARCHAR(3) NOT NULL,
  "prepared_by_user_id" TEXT NOT NULL,
  "approved_by_user_id" TEXT,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "accounting_budget_plan_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "accounting_budget_plan_tenantId_book_id_fiscal_year_id_name_key" ON "accounting_budget_plan"("tenantId", "book_id", "fiscal_year_id", "name");
CREATE INDEX "accounting_budget_plan_tenantId_book_id_fiscal_year_id_idx" ON "accounting_budget_plan"("tenantId", "book_id", "fiscal_year_id");

CREATE TABLE "accounting_budget_version" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" TEXT NOT NULL,
  "plan_id" UUID NOT NULL,
  "revision_number" INTEGER NOT NULL,
  "predecessor_id" UUID,
  "status" VARCHAR(24) NOT NULL DEFAULT 'DRAFT',
  "reason" VARCHAR(500),
  "prepared_by_user_id" TEXT NOT NULL,
  "approved_by_user_id" TEXT,
  "published_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "accounting_budget_version_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "accounting_budget_version_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "accounting_budget_plan"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "accounting_budget_version_tenantId_plan_id_revision_number_key" ON "accounting_budget_version"("tenantId", "plan_id", "revision_number");

CREATE TABLE "accounting_budget_line" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" TEXT NOT NULL,
  "plan_id" UUID NOT NULL,
  "version_id" UUID NOT NULL,
  "account_identity_id" UUID NOT NULL,
  "scope_key" VARCHAR(500) NOT NULL,
  "annual_amount" DECIMAL(20,4) NOT NULL,
  "currency" VARCHAR(3) NOT NULL,
  "notes" VARCHAR(500),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "accounting_budget_line_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "accounting_budget_line_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "accounting_budget_plan"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "accounting_budget_line_version_id_fkey" FOREIGN KEY ("version_id") REFERENCES "accounting_budget_version"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "accounting_budget_line_tenantId_version_id_account_identity_id_scope_key_key" ON "accounting_budget_line"("tenantId", "version_id", "account_identity_id", "scope_key");
CREATE INDEX "accounting_budget_line_tenantId_version_id_idx" ON "accounting_budget_line"("tenantId", "version_id");

CREATE TABLE "accounting_budget_line_dimension" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" TEXT NOT NULL,
  "line_id" UUID NOT NULL,
  "level_identity_id" UUID NOT NULL,
  "value_id" UUID NOT NULL,
  "level_ordinal" INTEGER NOT NULL,
  CONSTRAINT "accounting_budget_line_dimension_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "accounting_budget_line_dimension_line_id_fkey" FOREIGN KEY ("line_id") REFERENCES "accounting_budget_line"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "accounting_budget_line_dimension_tenantId_line_id_level_ordinal_key" ON "accounting_budget_line_dimension"("tenantId", "line_id", "level_ordinal");

CREATE TABLE "accounting_budget_period_allocation" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" TEXT NOT NULL,
  "line_id" UUID NOT NULL,
  "period_id" UUID NOT NULL,
  "amount" DECIMAL(20,4) NOT NULL,
  CONSTRAINT "accounting_budget_period_allocation_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "accounting_budget_period_allocation_line_id_fkey" FOREIGN KEY ("line_id") REFERENCES "accounting_budget_line"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "accounting_budget_period_allocation_tenantId_line_id_period_id_key" ON "accounting_budget_period_allocation"("tenantId", "line_id", "period_id");

CREATE TABLE "accounting_budget_control_policy" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" TEXT NOT NULL,
  "book_id" UUID NOT NULL,
  "version" INTEGER NOT NULL,
  "status" VARCHAR(24) NOT NULL DEFAULT 'DRAFT',
  "mode" VARCHAR(8) NOT NULL,
  "settlement_basis" VARCHAR(24) NOT NULL,
  "plan_id" UUID,
  "effective_from" TIMESTAMPTZ(6) NOT NULL,
  "prepared_by_user_id" TEXT NOT NULL,
  "approved_by_user_id" TEXT,
  "published_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "accounting_budget_control_policy_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "accounting_budget_control_policy_tenantId_book_id_version_key" ON "accounting_budget_control_policy"("tenantId", "book_id", "version");

CREATE TABLE "accounting_budget_control_account" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" TEXT NOT NULL,
  "policy_id" UUID NOT NULL,
  "account_identity_id" UUID NOT NULL,
  CONSTRAINT "accounting_budget_control_account_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "accounting_budget_control_account_policy_id_fkey" FOREIGN KEY ("policy_id") REFERENCES "accounting_budget_control_policy"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "accounting_budget_control_account_tenantId_policy_id_account_identity_id_key" ON "accounting_budget_control_account"("tenantId", "policy_id", "account_identity_id");

CREATE TABLE "accounting_budget_commitment" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" TEXT NOT NULL,
  "book_id" UUID NOT NULL,
  "plan_id" UUID NOT NULL,
  "budget_line_id" UUID NOT NULL,
  "period_id" UUID NOT NULL,
  "source_type" VARCHAR(32) NOT NULL,
  "source_document_id" VARCHAR(64) NOT NULL,
  "source_line_id" VARCHAR(64),
  "original_amount" DECIMAL(20,4) NOT NULL,
  "matched_actual" DECIMAL(20,4) NOT NULL DEFAULT 0,
  "released_amount" DECIMAL(20,4) NOT NULL DEFAULT 0,
  "currency" VARCHAR(3) NOT NULL,
  "business_date" DATE NOT NULL,
  "status" VARCHAR(24) NOT NULL DEFAULT 'COMMITTED',
  "policy_id" UUID,
  "policy_version" INTEGER,
  "exception_id" UUID,
  "idempotency_key" VARCHAR(128) NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "accounting_budget_commitment_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "accounting_budget_commitment_tenantId_book_id_idempotency_key_key" ON "accounting_budget_commitment"("tenantId", "book_id", "idempotency_key");
CREATE INDEX "accounting_budget_commitment_tenantId_source_type_source_document_id_idx" ON "accounting_budget_commitment"("tenantId", "source_type", "source_document_id");
CREATE INDEX "accounting_budget_commitment_tenantId_budget_line_id_status_idx" ON "accounting_budget_commitment"("tenantId", "budget_line_id", "status");

CREATE TABLE "accounting_budget_commitment_dimension" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" TEXT NOT NULL,
  "commitment_id" UUID NOT NULL,
  "level_identity_id" UUID NOT NULL,
  "value_id" UUID NOT NULL,
  "level_ordinal" INTEGER NOT NULL,
  CONSTRAINT "accounting_budget_commitment_dimension_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "accounting_budget_commitment_dimension_commitment_id_fkey" FOREIGN KEY ("commitment_id") REFERENCES "accounting_budget_commitment"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "accounting_budget_commitment_dimension_tenantId_commitment_id_level_ordinal_key" ON "accounting_budget_commitment_dimension"("tenantId", "commitment_id", "level_ordinal");

CREATE TABLE "accounting_budget_commitment_event" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" TEXT NOT NULL,
  "commitment_id" UUID NOT NULL,
  "kind" VARCHAR(24) NOT NULL,
  "amount" DECIMAL(20,4) NOT NULL,
  "journal_entry_id" UUID,
  "actor_user_id" TEXT,
  "note" VARCHAR(500),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "accounting_budget_commitment_event_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "accounting_budget_commitment_event_commitment_id_fkey" FOREIGN KEY ("commitment_id") REFERENCES "accounting_budget_commitment"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "accounting_budget_commitment_event_tenantId_commitment_id_idx" ON "accounting_budget_commitment_event"("tenantId", "commitment_id");

CREATE TABLE "accounting_budget_exception" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" TEXT NOT NULL,
  "book_id" UUID NOT NULL,
  "budget_line_id" UUID NOT NULL,
  "period_id" UUID NOT NULL,
  "amount" DECIMAL(20,4) NOT NULL,
  "reason" VARCHAR(500) NOT NULL,
  "status" VARCHAR(24) NOT NULL DEFAULT 'REQUESTED',
  "requested_by_user_id" TEXT NOT NULL,
  "approved_by_user_id" TEXT,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "accounting_budget_exception_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "accounting_budget_exception_tenantId_book_id_idx" ON "accounting_budget_exception"("tenantId", "book_id");

CREATE TABLE "accounting_budget_transfer" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" TEXT NOT NULL,
  "version_id" UUID NOT NULL,
  "from_line_id" UUID NOT NULL,
  "to_line_id" UUID NOT NULL,
  "from_period_id" UUID NOT NULL,
  "to_period_id" UUID NOT NULL,
  "amount" DECIMAL(20,4) NOT NULL,
  "reason" VARCHAR(500) NOT NULL,
  "status" VARCHAR(24) NOT NULL DEFAULT 'DRAFT',
  "prepared_by_user_id" TEXT NOT NULL,
  "approved_by_user_id" TEXT,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "accounting_budget_transfer_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "accounting_budget_transfer_tenantId_version_id_idx" ON "accounting_budget_transfer"("tenantId", "version_id");

ALTER TYPE "ApprovalSubjectType" ADD VALUE IF NOT EXISTS 'BUDGET_VERSION';
ALTER TYPE "ApprovalSubjectType" ADD VALUE IF NOT EXISTS 'BUDGET_CONTROL_POLICY';
ALTER TYPE "ApprovalSubjectType" ADD VALUE IF NOT EXISTS 'BUDGET_TRANSFER';
ALTER TYPE "ApprovalSubjectType" ADD VALUE IF NOT EXISTS 'BUDGET_EXCEPTION';
