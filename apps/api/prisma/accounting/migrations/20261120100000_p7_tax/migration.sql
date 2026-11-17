-- PHASE 7A — TAX ENGINE (FL-032).
-- Accounting-owned, per-Book versioned tax policy + computed invoice-line tax
-- snapshots. Enum VALUES are only ever added with IF NOT EXISTS and are never
-- INSERTed into a row inside this batch (55P04 cannot fire); the new enum types
-- are created whole (CREATE TYPE), which is safe to use immediately.
-- Guard: apps/api/src/modules/accounting/accounting-migration-authoring.spec.ts

ALTER TYPE "ApprovalSubjectType" ADD VALUE IF NOT EXISTS 'TAX_POLICY';

CREATE TYPE "TaxPolicyStatus" AS ENUM ('DRAFT', 'VALIDATED', 'APPROVED', 'PUBLISHED', 'ARCHIVED');
CREATE TYPE "TaxCodeSide" AS ENUM ('INPUT', 'OUTPUT', 'BOTH');
CREATE TYPE "TaxCodeKind" AS ENUM ('STANDARD', 'REDUCED', 'ZERO_RATED', 'EXEMPT', 'OUTSIDE_SCOPE', 'WITHHOLDING');

CREATE TABLE "accounting_tax_policy" (
    "id" UUID NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "book_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "status" "TaxPolicyStatus" NOT NULL DEFAULT 'DRAFT',
    "effective_from" DATE NOT NULL,
    "effective_to" DATE,
    "jurisdiction" TEXT,
    "notes" TEXT,
    "created_by" TEXT NOT NULL,
    "validated_by" TEXT,
    "approved_by" TEXT,
    "published_by" TEXT,
    "published_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "accounting_tax_policy_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "accounting_tax_code" (
    "id" UUID NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "policy_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "title" TEXT,
    "side" "TaxCodeSide" NOT NULL,
    "kind" "TaxCodeKind" NOT NULL,
    "rate" DECIMAL(10,6) NOT NULL,
    "recoverable" BOOLEAN NOT NULL DEFAULT true,
    "account_identity_id" UUID,
    "withholding_account_id" UUID,
    "reporting_class" TEXT NOT NULL,
    "line_no" INTEGER NOT NULL,

    CONSTRAINT "accounting_tax_code_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "accounting_ap_invoice_line_tax" (
    "id" UUID NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "invoice_id" UUID NOT NULL,
    "line_id" UUID NOT NULL,
    "tax_code" TEXT NOT NULL,
    "kind" "TaxCodeKind" NOT NULL,
    "rate_applied" DECIMAL(10,6) NOT NULL,
    "base_amount" DECIMAL(20,4) NOT NULL,
    "tax_amount" DECIMAL(20,4) NOT NULL,
    "prices_inclusive" BOOLEAN NOT NULL,
    "recoverable" BOOLEAN NOT NULL,
    "account_identity_id" UUID,
    "withholding_account_id" UUID,
    "reporting_class" TEXT NOT NULL,
    "policy_version_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "accounting_ap_invoice_line_tax_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "accounting_ar_invoice_line_tax" (
    "id" UUID NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "invoice_id" UUID NOT NULL,
    "line_id" UUID NOT NULL,
    "tax_code" TEXT NOT NULL,
    "kind" "TaxCodeKind" NOT NULL,
    "rate_applied" DECIMAL(10,6) NOT NULL,
    "base_amount" DECIMAL(20,4) NOT NULL,
    "tax_amount" DECIMAL(20,4) NOT NULL,
    "prices_inclusive" BOOLEAN NOT NULL,
    "recoverable" BOOLEAN NOT NULL,
    "account_identity_id" UUID,
    "withholding_account_id" UUID,
    "reporting_class" TEXT NOT NULL,
    "policy_version_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "accounting_ar_invoice_line_tax_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "accounting_ap_invoice"
    ADD COLUMN "prices_include_tax" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "tax_total" DECIMAL(20,4) NOT NULL DEFAULT 0;

ALTER TABLE "accounting_ar_invoice"
    ADD COLUMN "prices_include_tax" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "tax_total" DECIMAL(20,4) NOT NULL DEFAULT 0;

CREATE UNIQUE INDEX "accounting_tax_policy_tenantId_bookId_version_key" ON "accounting_tax_policy"("tenant_id", "book_id", "version");
CREATE UNIQUE INDEX "accounting_tax_policy_tenantId_id_key" ON "accounting_tax_policy"("tenant_id", "id");
CREATE INDEX "accounting_tax_policy_tenantId_bookId_status_effectiveFrom_idx" ON "accounting_tax_policy"("tenant_id", "book_id", "status", "effective_from");

CREATE UNIQUE INDEX "accounting_tax_code_tenantId_policyId_code_key" ON "accounting_tax_code"("tenant_id", "policy_id", "code");
CREATE UNIQUE INDEX "accounting_tax_code_tenantId_id_key" ON "accounting_tax_code"("tenant_id", "id");
CREATE INDEX "accounting_tax_code_tenantId_policyId_idx" ON "accounting_tax_code"("tenant_id", "policy_id");

CREATE UNIQUE INDEX "accounting_ap_invoice_line_tax_tenantId_lineId_key" ON "accounting_ap_invoice_line_tax"("tenant_id", "line_id");
CREATE INDEX "accounting_ap_invoice_line_tax_tenantId_invoiceId_idx" ON "accounting_ap_invoice_line_tax"("tenant_id", "invoice_id");
CREATE INDEX "accounting_ap_invoice_line_tax_tenantId_reportingClass_idx" ON "accounting_ap_invoice_line_tax"("tenant_id", "reporting_class");

CREATE UNIQUE INDEX "accounting_ar_invoice_line_tax_tenantId_lineId_key" ON "accounting_ar_invoice_line_tax"("tenant_id", "line_id");
CREATE INDEX "accounting_ar_invoice_line_tax_tenantId_invoiceId_idx" ON "accounting_ar_invoice_line_tax"("tenant_id", "invoice_id");
CREATE INDEX "accounting_ar_invoice_line_tax_tenantId_reportingClass_idx" ON "accounting_ar_invoice_line_tax"("tenant_id", "reporting_class");

ALTER TABLE "accounting_tax_code" ADD CONSTRAINT "accounting_tax_code_policy_fkey"
    FOREIGN KEY ("tenant_id", "policy_id") REFERENCES "accounting_tax_policy"("tenant_id", "id")
    ON DELETE CASCADE ON UPDATE CASCADE;
