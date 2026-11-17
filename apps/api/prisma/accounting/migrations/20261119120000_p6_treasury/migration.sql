-- PHASE 6 — TREASURY (domain model §2.4, A11–A14). Accounting-owned treasury
-- subledger: bank/cash accounts, payment/receipt orders, transfers, cheque
-- register + append-only events, statement imports, reconciliation, petty cash.
-- Enums via CREATE TYPE (no ALTER of existing types, no INSERT of seed data).

CREATE TYPE "TreasuryAccountKind" AS ENUM ('CASH', 'BANK');
CREATE TYPE "TreasuryAccountStatus" AS ENUM ('ACTIVE', 'INACTIVE');
CREATE TYPE "TreasuryMethod" AS ENUM ('CASH', 'TRANSFER', 'CHEQUE', 'CARD');
CREATE TYPE "TreasuryDocStatus" AS ENUM ('DRAFT', 'SUBMITTED', 'APPROVED', 'EXECUTED', 'CANCELLED');
CREATE TYPE "TreasuryCheckDirection" AS ENUM ('ISSUED', 'RECEIVED');
CREATE TYPE "TreasuryCheckStatus" AS ENUM ('ISSUED', 'DELIVERED', 'DEPOSITED', 'CLEARED', 'RETURNED', 'CANCELLED');
CREATE TYPE "StatementLineState" AS ENUM ('UNMATCHED', 'MATCHED', 'CLASSIFIED', 'REJECTED');
CREATE TYPE "ReconciliationStatus" AS ENUM ('OPEN', 'SUBMITTED', 'APPROVED', 'REJECTED');
CREATE TYPE "PettyFundStatus" AS ENUM ('ACTIVE', 'CLOSED');
CREATE TYPE "PettyVoucherKind" AS ENUM ('EXPENSE', 'REPLENISHMENT', 'VARIANCE');
CREATE TYPE "PettyVoucherStatus" AS ENUM ('DRAFT', 'SUBMITTED', 'APPROVED', 'POSTED', 'REJECTED');

CREATE TABLE "accounting_treasury_account" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" TEXT NOT NULL,
    "book_id" UUID NOT NULL,
    "kind" "TreasuryAccountKind" NOT NULL,
    "name" TEXT NOT NULL,
    "bank_name" TEXT,
    "branch" TEXT,
    "iban" TEXT,
    "account_number" TEXT,
    "card_number" TEXT,
    "external_ref" TEXT,
    "currency" TEXT NOT NULL,
    "gl_account_identity_id" UUID NOT NULL,
    "overdraft_limit" NUMERIC(20,4) NOT NULL DEFAULT 0,
    "status" "TreasuryAccountStatus" NOT NULL DEFAULT 'ACTIVE',
    "created_by" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "accounting_treasury_account_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "accounting_treasury_account_tenant_book_name_key"
      UNIQUE ("tenant_id", "book_id", "name")
);
CREATE INDEX "accounting_treasury_account_tenant_book_idx"
  ON "accounting_treasury_account" ("tenant_id", "book_id");

CREATE TABLE "accounting_treasury_payment" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" TEXT NOT NULL,
    "book_id" UUID NOT NULL,
    "treasury_account_id" UUID NOT NULL,
    "method" "TreasuryMethod" NOT NULL,
    "amount" NUMERIC(20,4) NOT NULL,
    "business_date" DATE NOT NULL,
    "payment_date" DATE,
    "reference" TEXT,
    "beneficiary_name" TEXT,
    "party_id" UUID,
    "ap_payment_id" UUID,
    "counterparty_account_id" UUID,
    "status" "TreasuryDocStatus" NOT NULL DEFAULT 'DRAFT',
    "journal_entry_id" UUID,
    "idempotency_key" TEXT,
    "created_by" TEXT NOT NULL,
    "submitted_by" TEXT,
    "approved_by" TEXT,
    "executed_by" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "accounting_treasury_payment_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "accounting_treasury_payment_account_fkey"
      FOREIGN KEY ("treasury_account_id") REFERENCES "accounting_treasury_account"("id") ON DELETE RESTRICT
);
CREATE INDEX "accounting_treasury_payment_tenant_book_status_idx"
  ON "accounting_treasury_payment" ("tenant_id", "book_id", "status");
CREATE INDEX "accounting_treasury_payment_tenant_book_account_idx"
  ON "accounting_treasury_payment" ("tenant_id", "book_id", "treasury_account_id");

CREATE TABLE "accounting_treasury_receipt" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" TEXT NOT NULL,
    "book_id" UUID NOT NULL,
    "treasury_account_id" UUID NOT NULL,
    "method" "TreasuryMethod" NOT NULL,
    "amount" NUMERIC(20,4) NOT NULL,
    "business_date" DATE NOT NULL,
    "receipt_date" DATE,
    "reference" TEXT,
    "payer_name" TEXT,
    "party_id" UUID,
    "ar_receipt_id" UUID,
    "counterparty_account_id" UUID,
    "status" "TreasuryDocStatus" NOT NULL DEFAULT 'DRAFT',
    "journal_entry_id" UUID,
    "idempotency_key" TEXT,
    "created_by" TEXT NOT NULL,
    "submitted_by" TEXT,
    "approved_by" TEXT,
    "executed_by" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "accounting_treasury_receipt_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "accounting_treasury_receipt_account_fkey"
      FOREIGN KEY ("treasury_account_id") REFERENCES "accounting_treasury_account"("id") ON DELETE RESTRICT
);
CREATE INDEX "accounting_treasury_receipt_tenant_book_status_idx"
  ON "accounting_treasury_receipt" ("tenant_id", "book_id", "status");
CREATE INDEX "accounting_treasury_receipt_tenant_book_account_idx"
  ON "accounting_treasury_receipt" ("tenant_id", "book_id", "treasury_account_id");

CREATE TABLE "accounting_treasury_transfer" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" TEXT NOT NULL,
    "book_id" UUID NOT NULL,
    "source_account_id" UUID NOT NULL,
    "destination_account_id" UUID NOT NULL,
    "amount" NUMERIC(20,4) NOT NULL,
    "business_date" DATE NOT NULL,
    "reference" TEXT,
    "fee_amount" NUMERIC(20,4),
    "fee_account_identity_id" UUID,
    "status" "TreasuryDocStatus" NOT NULL DEFAULT 'DRAFT',
    "journal_entry_id" UUID,
    "idempotency_key" TEXT,
    "created_by" TEXT NOT NULL,
    "submitted_by" TEXT,
    "approved_by" TEXT,
    "executed_by" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "accounting_treasury_transfer_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "accounting_treasury_transfer_source_fkey"
      FOREIGN KEY ("source_account_id") REFERENCES "accounting_treasury_account"("id") ON DELETE RESTRICT,
    CONSTRAINT "accounting_treasury_transfer_dest_fkey"
      FOREIGN KEY ("destination_account_id") REFERENCES "accounting_treasury_account"("id") ON DELETE RESTRICT
);
CREATE INDEX "accounting_treasury_transfer_tenant_book_status_idx"
  ON "accounting_treasury_transfer" ("tenant_id", "book_id", "status");

CREATE TABLE "accounting_treasury_check" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" TEXT NOT NULL,
    "book_id" UUID NOT NULL,
    "treasury_account_id" UUID NOT NULL,
    "direction" "TreasuryCheckDirection" NOT NULL,
    "series" TEXT,
    "number" TEXT NOT NULL,
    "beneficiary" TEXT NOT NULL,
    "amount" NUMERIC(20,4) NOT NULL,
    "currency" TEXT NOT NULL,
    "issue_date" DATE NOT NULL,
    "due_date" DATE,
    "status" "TreasuryCheckStatus" NOT NULL,
    "check_request_id" TEXT,
    "created_by" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "accounting_treasury_check_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "accounting_treasury_check_tenant_book_dir_number_key"
      UNIQUE ("tenant_id", "book_id", "direction", "number"),
    CONSTRAINT "accounting_treasury_check_account_fkey"
      FOREIGN KEY ("treasury_account_id") REFERENCES "accounting_treasury_account"("id") ON DELETE RESTRICT
);
CREATE INDEX "accounting_treasury_check_tenant_book_status_idx"
  ON "accounting_treasury_check" ("tenant_id", "book_id", "status");

CREATE TABLE "accounting_treasury_check_event" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" TEXT NOT NULL,
    "book_id" UUID NOT NULL,
    "check_id" UUID NOT NULL,
    "sequence" INTEGER NOT NULL,
    "status" "TreasuryCheckStatus" NOT NULL,
    "actor_user_id" TEXT NOT NULL,
    "note" TEXT,
    "journal_entry_id" UUID,
    "idempotency_key" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "accounting_treasury_check_event_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "accounting_treasury_check_event_check_seq_key"
      UNIQUE ("check_id", "sequence"),
    CONSTRAINT "accounting_treasury_check_event_idem_key"
      UNIQUE ("idempotency_key"),
    CONSTRAINT "accounting_treasury_check_event_check_fkey"
      FOREIGN KEY ("check_id") REFERENCES "accounting_treasury_check"("id") ON DELETE RESTRICT
);
CREATE INDEX "accounting_treasury_check_event_tenant_book_idx"
  ON "accounting_treasury_check_event" ("tenant_id", "book_id");

CREATE TABLE "accounting_bank_statement" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" TEXT NOT NULL,
    "book_id" UUID NOT NULL,
    "treasury_account_id" UUID NOT NULL,
    "period_start" DATE NOT NULL,
    "period_end" DATE NOT NULL,
    "opening_balance" NUMERIC(20,4) NOT NULL,
    "closing_balance" NUMERIC(20,4) NOT NULL,
    "format_version" TEXT NOT NULL,
    "file_name" TEXT,
    "imported_by" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "accounting_bank_statement_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "accounting_bank_statement_account_fkey"
      FOREIGN KEY ("treasury_account_id") REFERENCES "accounting_treasury_account"("id") ON DELETE RESTRICT
);
CREATE INDEX "accounting_bank_statement_tenant_book_account_idx"
  ON "accounting_bank_statement" ("tenant_id", "book_id", "treasury_account_id");

CREATE TABLE "accounting_bank_statement_line" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" TEXT NOT NULL,
    "book_id" UUID NOT NULL,
    "statement_id" UUID NOT NULL,
    "treasury_account_id" UUID NOT NULL,
    "row_no" INTEGER NOT NULL,
    "transaction_date" DATE NOT NULL,
    "value_date" DATE,
    "amount" NUMERIC(20,4) NOT NULL,
    "direction" TEXT NOT NULL,
    "reference" TEXT,
    "description" TEXT,
    "dedup_key" TEXT NOT NULL,
    "state" "StatementLineState" NOT NULL DEFAULT 'UNMATCHED',
    "matched_journal_line_id" UUID,
    "classification" TEXT,
    "classified_reason" TEXT,
    "classified_by" TEXT,
    "journal_entry_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "accounting_bank_statement_line_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "accounting_bank_statement_line_dedup_key"
      UNIQUE ("tenant_id", "treasury_account_id", "dedup_key"),
    CONSTRAINT "accounting_bank_statement_line_statement_fkey"
      FOREIGN KEY ("statement_id") REFERENCES "accounting_bank_statement"("id") ON DELETE RESTRICT
);
CREATE INDEX "accounting_bank_statement_line_state_idx"
  ON "accounting_bank_statement_line" ("tenant_id", "book_id", "statement_id", "state");

CREATE TABLE "accounting_bank_reconciliation" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" TEXT NOT NULL,
    "book_id" UUID NOT NULL,
    "treasury_account_id" UUID NOT NULL,
    "statement_id" UUID NOT NULL,
    "bank_statement_balance" NUMERIC(20,4) NOT NULL,
    "gl_balance" NUMERIC(20,4) NOT NULL,
    "outstanding_payments" NUMERIC(20,4) NOT NULL,
    "deposits_in_transit" NUMERIC(20,4) NOT NULL,
    "classified_differences" NUMERIC(20,4) NOT NULL,
    "computed_difference" NUMERIC(20,4) NOT NULL,
    "status" "ReconciliationStatus" NOT NULL DEFAULT 'OPEN',
    "created_by" TEXT NOT NULL,
    "submitted_by" TEXT,
    "approved_by" TEXT,
    "approved_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "accounting_bank_reconciliation_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "accounting_bank_reconciliation_statement_fkey"
      FOREIGN KEY ("statement_id") REFERENCES "accounting_bank_statement"("id") ON DELETE RESTRICT
);
CREATE INDEX "accounting_bank_reconciliation_tenant_book_account_idx"
  ON "accounting_bank_reconciliation" ("tenant_id", "book_id", "treasury_account_id");

CREATE TABLE "accounting_petty_fund" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" TEXT NOT NULL,
    "book_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "custodian_user_id" TEXT NOT NULL,
    "treasury_account_id" UUID NOT NULL,
    "float_amount" NUMERIC(20,4) NOT NULL,
    "status" "PettyFundStatus" NOT NULL DEFAULT 'ACTIVE',
    "created_by" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "accounting_petty_fund_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "accounting_petty_fund_tenant_book_name_key"
      UNIQUE ("tenant_id", "book_id", "name"),
    CONSTRAINT "accounting_petty_fund_account_fkey"
      FOREIGN KEY ("treasury_account_id") REFERENCES "accounting_treasury_account"("id") ON DELETE RESTRICT
);

CREATE TABLE "accounting_petty_voucher" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" TEXT NOT NULL,
    "book_id" UUID NOT NULL,
    "fund_id" UUID NOT NULL,
    "kind" "PettyVoucherKind" NOT NULL,
    "description" TEXT NOT NULL,
    "amount" NUMERIC(20,4) NOT NULL,
    "business_date" DATE NOT NULL,
    "account_identity_id" UUID,
    "source_account_id" UUID,
    "status" "PettyVoucherStatus" NOT NULL DEFAULT 'DRAFT',
    "journal_entry_id" UUID,
    "idempotency_key" TEXT,
    "created_by" TEXT NOT NULL,
    "submitted_by" TEXT,
    "approved_by" TEXT,
    "posted_by" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "accounting_petty_voucher_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "accounting_petty_voucher_fund_fkey"
      FOREIGN KEY ("fund_id") REFERENCES "accounting_petty_fund"("id") ON DELETE RESTRICT
);
CREATE INDEX "accounting_petty_voucher_fund_status_idx"
  ON "accounting_petty_voucher" ("tenant_id", "book_id", "fund_id", "status");

-- Approval subject types for the four-eyes record of treasury documents.
ALTER TYPE "ApprovalSubjectType" ADD VALUE IF NOT EXISTS 'TREASURY_PAYMENT';
ALTER TYPE "ApprovalSubjectType" ADD VALUE IF NOT EXISTS 'TREASURY_RECEIPT';
ALTER TYPE "ApprovalSubjectType" ADD VALUE IF NOT EXISTS 'TREASURY_TRANSFER';
ALTER TYPE "ApprovalSubjectType" ADD VALUE IF NOT EXISTS 'TREASURY_RECONCILE';
ALTER TYPE "ApprovalSubjectType" ADD VALUE IF NOT EXISTS 'TREASURY_PETTY';
