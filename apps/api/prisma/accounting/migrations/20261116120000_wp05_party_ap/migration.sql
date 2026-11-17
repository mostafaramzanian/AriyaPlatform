-- WP-05 STEP B — PARTY & ACCOUNTS PAYABLE (`FL-024`, `FL-025`)
--
-- Party is BOOK-scoped (INV-26: the control account must belong to the book's
-- pinned chart). The external link is the opaque (source_type, source_id) pair
-- — no cross-database FK is possible or attempted (DR-03). Posted documents
-- carry party name/ref snapshots so a rename never rewrites history.
--
-- ALTER TYPE ... ADD VALUE for ApprovalSubjectType must precede any INSERT of
-- the new values; no statement in this migration inserts approval rows.

ALTER TYPE "ApprovalSubjectType" ADD VALUE IF NOT EXISTS 'AP_INVOICE';
ALTER TYPE "ApprovalSubjectType" ADD VALUE IF NOT EXISTS 'AP_PAYMENT';

CREATE TYPE "PartyKind" AS ENUM ('CUSTOMER', 'SUPPLIER', 'OTHER');
CREATE TYPE "PartyStatus" AS ENUM ('ACTIVE', 'INACTIVE');
CREATE TYPE "ApInvoiceStatus" AS ENUM ('DRAFT', 'SUBMITTED', 'APPROVED', 'POSTED', 'PARTIALLY_PAID', 'PAID', 'VOID');
CREATE TYPE "ApPaymentStatus" AS ENUM ('DRAFT', 'SUBMITTED', 'APPROVED', 'POSTED', 'VOID');
CREATE TYPE "ApPaymentMethod" AS ENUM ('CASH', 'TRANSFER', 'CHEQUE', 'CARD');

CREATE TABLE "accounting_party" (
    "id" UUID NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "book_id" UUID NOT NULL,
    "kind" "PartyKind" NOT NULL,
    "name" TEXT NOT NULL,
    "status" "PartyStatus" NOT NULL DEFAULT 'ACTIVE',
    "source_type" TEXT,
    "source_id" TEXT,
    "control_account_identity_id" UUID NOT NULL,
    "currency_code" TEXT,
    "payment_terms" TEXT,
    "credit_limit" NUMERIC(20,4),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "accounting_party_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "accounting_ap_invoice" (
    "id" UUID NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "book_id" UUID NOT NULL,
    "party_id" UUID NOT NULL,
    "journal_id" UUID,
    "invoice_number" TEXT NOT NULL,
    "supplier_ref" TEXT,
    "business_date" DATE NOT NULL,
    "due_date" DATE,
    "currency_code" TEXT NOT NULL,
    "status" "ApInvoiceStatus" NOT NULL DEFAULT 'DRAFT',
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
    CONSTRAINT "accounting_ap_invoice_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "accounting_ap_invoice_lines_positive" CHECK ("total_amount" > 0)
);

CREATE TABLE "accounting_ap_invoice_line" (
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
    CONSTRAINT "accounting_ap_invoice_line_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "accounting_ap_invoice_line_amount_positive" CHECK ("amount" > 0)
);

CREATE TABLE "accounting_ap_payment" (
    "id" UUID NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "book_id" UUID NOT NULL,
    "party_id" UUID NOT NULL,
    "journal_id" UUID,
    "method" "ApPaymentMethod" NOT NULL,
    "business_date" DATE NOT NULL,
    "amount" NUMERIC(20,4) NOT NULL,
    "currency_code" TEXT NOT NULL,
    "counter_account_identity_id" UUID NOT NULL,
    "reference" TEXT,
    "status" "ApPaymentStatus" NOT NULL DEFAULT 'DRAFT',
    "party_name_snapshot" TEXT NOT NULL,
    "party_ref_snapshot" TEXT NOT NULL,
    "created_by_user_id" TEXT NOT NULL,
    "approved_by_user_id" TEXT,
    "posted_by_user_id" TEXT,
    "posted_entry_id" UUID,
    "idempotency_key" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "accounting_ap_payment_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "accounting_ap_payment_amount_positive" CHECK ("amount" > 0)
);

CREATE TABLE "accounting_ap_allocation" (
    "id" UUID NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "payment_id" UUID NOT NULL,
    "invoice_id" UUID NOT NULL,
    "amount" NUMERIC(20,4) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "accounting_ap_allocation_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "accounting_ap_allocation_amount_positive" CHECK ("amount" > 0)
);

CREATE UNIQUE INDEX "accounting_party_tenant_id_book_id_kind_name_key" ON "accounting_party"("tenant_id", "book_id", "kind", "name");
CREATE UNIQUE INDEX "accounting_party_tenant_id_source_type_source_id_key" ON "accounting_party"("tenant_id", "source_type", "source_id");
CREATE INDEX "accounting_party_tenant_id_book_id_idx" ON "accounting_party"("tenant_id", "book_id");

CREATE UNIQUE INDEX "accounting_ap_invoice_tenant_id_book_id_party_id_invoice_number_key" ON "accounting_ap_invoice"("tenant_id", "book_id", "party_id", "invoice_number");
CREATE INDEX "accounting_ap_invoice_tenant_id_book_id_status_idx" ON "accounting_ap_invoice"("tenant_id", "book_id", "status");
CREATE INDEX "accounting_ap_invoice_tenant_id_book_id_business_date_idx" ON "accounting_ap_invoice"("tenant_id", "book_id", "business_date");

CREATE UNIQUE INDEX "accounting_ap_invoice_line_tenant_id_invoice_id_line_no_key" ON "accounting_ap_invoice_line"("tenant_id", "invoice_id", "line_no");

CREATE INDEX "accounting_ap_payment_tenant_id_book_id_status_idx" ON "accounting_ap_payment"("tenant_id", "book_id", "status");

CREATE UNIQUE INDEX "accounting_ap_allocation_payment_id_invoice_id_key" ON "accounting_ap_allocation"("payment_id", "invoice_id");
CREATE INDEX "accounting_ap_allocation_tenant_id_invoice_id_idx" ON "accounting_ap_allocation"("tenant_id", "invoice_id");

ALTER TABLE "accounting_ap_invoice" ADD CONSTRAINT "accounting_ap_invoice_party_id_fkey" FOREIGN KEY ("party_id") REFERENCES "accounting_party"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "accounting_ap_invoice" ADD CONSTRAINT "accounting_ap_invoice_posted_entry_id_fkey" FOREIGN KEY ("posted_entry_id") REFERENCES "accounting_journal_entry"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "accounting_ap_invoice_line" ADD CONSTRAINT "accounting_ap_invoice_line_invoice_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "accounting_ap_invoice"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "accounting_ap_payment" ADD CONSTRAINT "accounting_ap_payment_party_id_fkey" FOREIGN KEY ("party_id") REFERENCES "accounting_party"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "accounting_ap_payment" ADD CONSTRAINT "accounting_ap_payment_posted_entry_id_fkey" FOREIGN KEY ("posted_entry_id") REFERENCES "accounting_journal_entry"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "accounting_ap_allocation" ADD CONSTRAINT "accounting_ap_allocation_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "accounting_ap_payment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "accounting_ap_allocation" ADD CONSTRAINT "accounting_ap_allocation_invoice_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "accounting_ap_invoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
