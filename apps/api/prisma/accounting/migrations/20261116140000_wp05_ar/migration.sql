-- WP-05 STEP C — ACCOUNTS RECEIVABLE (`FL-027`, `FL-028`)
--
-- Mirrors the AP fragment (`FL-024`/`FL-025`): book-scoped documents, party
-- snapshots, derived balances, deterministic idempotency keys. AR documents are
-- Accounting-owned per AC-INT-12 (no Sales Invoice exists upstream in v1).
--
-- ALTER TYPE ... ADD VALUE for ApprovalSubjectType precedes any use; this
-- migration contains NO INSERT, so the 55P04 hazard cannot fire.

ALTER TYPE "ApprovalSubjectType" ADD VALUE IF NOT EXISTS 'AR_INVOICE';
ALTER TYPE "ApprovalSubjectType" ADD VALUE IF NOT EXISTS 'AR_RECEIPT';

CREATE TYPE "ArInvoiceStatus" AS ENUM ('DRAFT', 'SUBMITTED', 'APPROVED', 'POSTED', 'PARTIALLY_PAID', 'PAID', 'VOID');
CREATE TYPE "ArReceiptStatus" AS ENUM ('DRAFT', 'SUBMITTED', 'APPROVED', 'POSTED', 'VOID');
CREATE TYPE "ArReceiptMethod" AS ENUM ('CASH', 'TRANSFER', 'CHEQUE', 'CARD');

CREATE TABLE "accounting_ar_invoice" (
    "id" UUID NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "book_id" UUID NOT NULL,
    "party_id" UUID NOT NULL,
    "journal_id" UUID,
    "invoice_number" TEXT NOT NULL,
    "customer_ref" TEXT,
    "business_date" DATE NOT NULL,
    "due_date" DATE,
    "currency_code" TEXT NOT NULL,
    "status" "ArInvoiceStatus" NOT NULL DEFAULT 'DRAFT',
    "total_amount" NUMERIC(20,4) NOT NULL,
    "party_name_snapshot" TEXT NOT NULL,
    "party_ref_snapshot" TEXT NOT NULL,
    "created_by_user_id" TEXT NOT NULL,
    "approved_by_user_id" TEXT,
    "posted_by_user_id" TEXT,
    "posted_entry_id" UUID,
    "idempotency_key" TEXT,
    "rejection_reason" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "accounting_ar_invoice_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "accounting_ar_invoice_lines_positive" CHECK ("total_amount" > 0)
);

CREATE TABLE "accounting_ar_invoice_line" (
    "id" UUID NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "invoice_id" UUID NOT NULL,
    "line_no" INTEGER NOT NULL,
    "account_identity_id" UUID NOT NULL,
    "description" TEXT,
    "amount" NUMERIC(20,4) NOT NULL,
    "quantity" NUMERIC(20,4),
    "unit_price" NUMERIC(20,4),
    "tax_code" TEXT,
    "dimensions" JSONB,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "accounting_ar_invoice_line_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "accounting_ar_invoice_line_amount_positive" CHECK ("amount" > 0)
);

CREATE TABLE "accounting_ar_receipt" (
    "id" UUID NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "book_id" UUID NOT NULL,
    "party_id" UUID NOT NULL,
    "journal_id" UUID,
    "method" "ArReceiptMethod" NOT NULL,
    "business_date" DATE NOT NULL,
    "amount" NUMERIC(20,4) NOT NULL,
    "currency_code" TEXT NOT NULL,
    "counter_account_identity_id" UUID NOT NULL,
    "reference" TEXT,
    "status" "ArReceiptStatus" NOT NULL DEFAULT 'DRAFT',
    "party_name_snapshot" TEXT NOT NULL,
    "party_ref_snapshot" TEXT NOT NULL,
    "created_by_user_id" TEXT NOT NULL,
    "approved_by_user_id" TEXT,
    "posted_by_user_id" TEXT,
    "posted_entry_id" UUID,
    "idempotency_key" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "accounting_ar_receipt_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "accounting_ar_receipt_amount_positive" CHECK ("amount" > 0)
);

CREATE TABLE "accounting_ar_allocation" (
    "id" UUID NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "receipt_id" UUID NOT NULL,
    "invoice_id" UUID NOT NULL,
    "amount" NUMERIC(20,4) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "accounting_ar_allocation_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "accounting_ar_allocation_amount_positive" CHECK ("amount" > 0)
);

CREATE UNIQUE INDEX "accounting_ar_invoice_tenant_id_book_id_party_id_invoice_number_key" ON "accounting_ar_invoice"("tenant_id", "book_id", "party_id", "invoice_number");
CREATE INDEX "accounting_ar_invoice_tenant_id_book_id_status_idx" ON "accounting_ar_invoice"("tenant_id", "book_id", "status");
CREATE INDEX "accounting_ar_invoice_tenant_id_book_id_business_date_idx" ON "accounting_ar_invoice"("tenant_id", "book_id", "business_date");

CREATE UNIQUE INDEX "accounting_ar_invoice_line_tenant_id_invoice_id_line_no_key" ON "accounting_ar_invoice_line"("tenant_id", "invoice_id", "line_no");

CREATE INDEX "accounting_ar_receipt_tenant_id_book_id_status_idx" ON "accounting_ar_receipt"("tenant_id", "book_id", "status");

CREATE UNIQUE INDEX "accounting_ar_allocation_receipt_id_invoice_id_key" ON "accounting_ar_allocation"("receipt_id", "invoice_id");
CREATE INDEX "accounting_ar_allocation_tenant_id_invoice_id_idx" ON "accounting_ar_allocation"("tenant_id", "invoice_id");

ALTER TABLE "accounting_ar_invoice" ADD CONSTRAINT "accounting_ar_invoice_party_id_fkey" FOREIGN KEY ("party_id") REFERENCES "accounting_party"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "accounting_ar_invoice" ADD CONSTRAINT "accounting_ar_invoice_posted_entry_id_fkey" FOREIGN KEY ("posted_entry_id") REFERENCES "accounting_journal_entry"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "accounting_ar_invoice_line" ADD CONSTRAINT "accounting_ar_invoice_line_invoice_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "accounting_ar_invoice"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "accounting_ar_receipt" ADD CONSTRAINT "accounting_ar_receipt_party_id_fkey" FOREIGN KEY ("party_id") REFERENCES "accounting_party"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "accounting_ar_receipt" ADD CONSTRAINT "accounting_ar_receipt_posted_entry_id_fkey" FOREIGN KEY ("posted_entry_id") REFERENCES "accounting_journal_entry"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "accounting_ar_allocation" ADD CONSTRAINT "accounting_ar_allocation_receipt_id_fkey" FOREIGN KEY ("receipt_id") REFERENCES "accounting_ar_receipt"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "accounting_ar_allocation" ADD CONSTRAINT "accounting_ar_allocation_invoice_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "accounting_ar_invoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
