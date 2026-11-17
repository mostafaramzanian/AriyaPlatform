-- ============================================================================
-- ARIYA ERP — ACCOUNTING FOUNDATION — THE ONE SIGNED BASELINE MIGRATION
-- ----------------------------------------------------------------------------
-- Table inventory: 22 (`14` §F§2.1). Enums: 11. Standalone uniques: 21 (U-01..U-20,
-- with U-16 carrying TWO keys). Composite primary keys: 3 (U-21, U-22 and
-- `accounting_document_counter`). Standalone indexes: 9 (I-01, I-02, I-03, I-04,
-- I-07, I-09, I-13, I-14, I-16). Partial indexes: 2 (I-05, I-08). Constraint-backed
-- indexes: 5 (I-06=U-08, I-10=U-14, I-11=U-12, I-12=U-17, I-15=U-07).
--
-- THE FOUR AUTHORING RULES (`09` §B§8.2), enforced by
-- `src/modules/accounting/accounting-migration-authoring.spec.ts`:
--   M-1  this file contains NO `ALTER TYPE ... ADD VALUE`; every enum is created whole by
--        `CREATE TYPE`, so no member can be "newly added" and used in the same batch —
--        the `SQLSTATE 55P04` hazard cannot arise here.
--   M-2  NO transaction-control statement (`BEGIN`/`COMMIT`/`ROLLBACK`) and NO
--        `CREATE INDEX CONCURRENTLY`. PostgreSQL's DDL transactionality is what makes this
--        migration all-or-nothing, and a file-written `COMMIT` would destroy it.
--   M-3  the FIRST statement is the read-only preflight below; the LAST is `I-05`, the
--        partial index that closes the open-draft race.
--   M-4  the guard is tested against synthetic counter-cases that MUST be flagged.
--
-- ADDITIVE ONLY: `CREATE TYPE`, `CREATE TABLE`, `CREATE INDEX`, `ALTER TABLE ... ADD
-- CONSTRAINT`. No `DROP`, no destructive `ALTER`, no data movement, no seed, no trigger,
-- no stored procedure, and no object belonging to `finance_db` or `core_db`.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- STATEMENT 1 OF THIS MIGRATION — THE READ-ONLY PREFLIGHT (`09` §B§8.3, M-3).
--
-- Every check below is READ-ONLY and every failure RAISES: a hard stop, never a warning.
-- A warning about the wrong database is how a destructive run destroys a shared one.
-- ---------------------------------------------------------------------------
DO $accounting_preflight$
DECLARE
  v_identifier numeric;
  v_database   text := current_database();
  v_existing   text;
  v_can_create boolean;
  v_server_num int := current_setting('server_version_num')::int;
  -- THE RECORDED REFUSAL SET (`09` §B§8.3 "compare with the run's recorded allowlist").
  -- 7696399482676613158 = the `ariya-dev-postgres` development cluster.
  -- 7707209978796007462 = the `aria-fs2b-s6-postgres` FS-2B stage-6 lab.
  v_refused    numeric[] := ARRAY[7696399482676613158::numeric, 7707209978796007462::numeric];
BEGIN
  -- (1) THE TARGET MUST BE THE ACCOUNTING DATABASE. A datasource pointed at another owner's
  --     database must never receive this DDL.
  IF v_database <> 'accounting_db' THEN
    RAISE EXCEPTION 'ACCOUNTING BASELINE PREFLIGHT: refusing to run against database "%". This baseline only ever creates the accounting schema in accounting_db.', v_database;
  END IF;

  -- (2) TARGET ATTESTATION (DR-14). Refuse a cluster whose `system_identifier` is one of the
  --     recorded dev / staging identifiers above.
  SELECT system_identifier::numeric INTO v_identifier FROM pg_control_system();
  IF v_identifier = ANY (v_refused) THEN
    RAISE EXCEPTION 'ACCOUNTING BASELINE PREFLIGHT: refusing to run on an attested dev/staging cluster (system_identifier=%).', v_identifier;
  END IF;

  -- (3) AN UNEXPECTED PRE-EXISTING ACCOUNTING SCHEMA IS A DEFECT, NOT A MERGE TARGET.
  SELECT to_regclass('public.accounting_book')::text INTO v_existing;
  IF v_existing IS NOT NULL THEN
    RAISE EXCEPTION 'ACCOUNTING BASELINE PREFLIGHT: public.accounting_book already exists (%). An unexpected pre-existing accounting schema is a defect, not a merge target.', v_existing;
  END IF;

  -- (4) THE MIGRATION ROLE MUST BE ABLE TO CREATE OBJECTS IN `public`.
  SELECT has_schema_privilege(current_user, 'public', 'CREATE') INTO v_can_create;
  IF v_can_create IS NOT TRUE THEN
    RAISE EXCEPTION 'ACCOUNTING BASELINE PREFLIGHT: role "%" cannot CREATE in schema public.', current_user;
  END IF;

  -- (5) VERSION FAMILY. `pg_control_system()` needs 10+; the contract is attested on 16.x.
  IF v_server_num < 160000 THEN
    RAISE EXCEPTION 'ACCOUNTING BASELINE PREFLIGHT: PostgreSQL % is older than the attested 16.x family.', v_server_num;
  END IF;

  -- (6) DELIBERATELY NOT CHECKED, and why (rather than silently omitted):
  --     * NO PostgreSQL EXTENSION is used by this baseline. Every identifier is supplied by
  --       the application (`uuid()` is generated client-side; no server-side function and no
  --       `gen_random_uuid()` default exists), so there is no extension availability to
  --       assert. `09` §B§8.3 qualifies that check with "anything the baseline uses".
  --     * THE FINANCIAL-HISTORY REVISION CHECK DOES NOT APPLY. The Finance
  --       Posting-Intent migration is explicitly excluded from the signed Stage 7 scope
  --       (Row 15, field 5 = NO). This baseline touches no `finance_db` object and must not
  --       trigger or depend on any financial migration.
  --     * "NO PRE-EXISTING ACCOUNTING DATA" is a POST-create check in `09` §B§8.3 and is
  --       marked there as informational; its place is acceptance, not a preflight that runs
  --       before a single table exists.
END
$accounting_preflight$;

-- CreateEnum
CREATE TYPE "LegalEntityStatus" AS ENUM ('ACTIVE', 'INACTIVE');

-- CreateEnum
CREATE TYPE "BookStatus" AS ENUM ('DRAFT', 'ACTIVE', 'CLOSED');

-- CreateEnum
CREATE TYPE "FiscalYearStatus" AS ENUM ('OPEN', 'CLOSING', 'CLOSED');

-- CreateEnum
CREATE TYPE "PeriodStatus" AS ENUM ('OPEN', 'CLOSED', 'LOCKED');

-- CreateEnum
CREATE TYPE "EntryStatus" AS ENUM ('DRAFT', 'SUBMITTED', 'APPROVED', 'POSTED', 'REVERSED', 'VOID');

-- CreateEnum
CREATE TYPE "EntryType" AS ENUM ('MANUAL', 'SYSTEM', 'OPENING', 'CLOSING', 'REVERSAL', 'ADJUSTMENT');

-- CreateEnum
CREATE TYPE "PostingBatchKind" AS ENUM ('PORT_CALL', 'SWEEPER', 'OPENING', 'CLOSING', 'MANUAL_BULK');

-- CreateEnum
CREATE TYPE "PostingResultStatus" AS ENUM ('ACCEPTED', 'PENDING', 'REJECTED');

-- CreateEnum
CREATE TYPE "OpeningBalanceStatus" AS ENUM ('DRAFT', 'RECONCILED', 'APPROVED', 'POSTED');

-- CreateEnum
CREATE TYPE "ApprovalSubjectType" AS ENUM ('JOURNAL_ENTRY', 'OPENING_BALANCE', 'ADJUSTMENT', 'PERIOD_REOPEN');

-- CreateEnum
CREATE TYPE "ApprovalDecision" AS ENUM ('APPROVED', 'REJECTED');

-- CreateTable
CREATE TABLE "accounting_legal_entity" (
    "id" UUID NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "status" "LegalEntityStatus" NOT NULL,
    "base_currency_code" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "accounting_legal_entity_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "accounting_book" (
    "id" UUID NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "legal_entity_id" UUID NOT NULL,
    "framework" TEXT NOT NULL,
    "status" "BookStatus" NOT NULL,
    "chart_version_id" UUID NOT NULL,
    "rounding_difference_account_id" UUID NOT NULL,
    "functional_currency_code" TEXT NOT NULL,
    "rounding_policy" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "accounting_book_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "accounting_fiscal_year" (
    "id" UUID NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "book_id" UUID NOT NULL,
    "year_label" TEXT NOT NULL,
    "start_date" DATE NOT NULL,
    "end_date" DATE NOT NULL,
    "status" "FiscalYearStatus" NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "accounting_fiscal_year_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "accounting_period" (
    "id" UUID NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "book_id" UUID NOT NULL,
    "fiscal_year_id" UUID NOT NULL,
    "period_number" INTEGER NOT NULL,
    "start_date" DATE NOT NULL,
    "end_date" DATE NOT NULL,
    "status" "PeriodStatus" NOT NULL,
    "closed_by_user_id" TEXT,
    "closed_at" TIMESTAMPTZ(6),
    "reopen_reason" TEXT,
    "reopen_count" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "accounting_period_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "accounting_currency" (
    "id" UUID NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "iso_code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "exponent" SMALLINT NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "accounting_currency_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "accounting_exchange_rate" (
    "id" UUID NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "book_id" UUID NOT NULL,
    "from_code" TEXT NOT NULL,
    "to_code" TEXT NOT NULL,
    "rate_type" TEXT NOT NULL,
    "effective_date" DATE NOT NULL,
    "rate" DECIMAL(20,10) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "accounting_exchange_rate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "accounting_journal" (
    "id" UUID NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "book_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "accounting_journal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "accounting_document_counter" (
    "tenant_id" TEXT NOT NULL,
    "book_id" UUID NOT NULL,
    "journal_id" UUID NOT NULL,
    "year_label" TEXT NOT NULL,
    "last_number" BIGINT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "accounting_document_counter_pkey" PRIMARY KEY ("tenant_id","book_id","journal_id","year_label")
);

-- CreateTable
CREATE TABLE "accounting_journal_entry" (
    "id" UUID NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "book_id" UUID NOT NULL,
    "journal_id" UUID NOT NULL,
    "period_id" UUID NOT NULL,
    "batch_id" UUID,
    "entry_number" BIGINT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "entry_type" "EntryType" NOT NULL,
    "status" "EntryStatus" NOT NULL,
    "business_date" DATE NOT NULL,
    "description" TEXT,
    "created_by_user_id" TEXT NOT NULL,
    "posted_by_user_id" TEXT,
    "posted_at" TIMESTAMPTZ(6),
    "source_context" TEXT,
    "source_type" TEXT,
    "source_id" TEXT,
    "source_state" TEXT,
    "rule_version" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "accounting_journal_entry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "accounting_journal_line" (
    "id" UUID NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "book_id" UUID NOT NULL,
    "entry_id" UUID NOT NULL,
    "period_id" UUID NOT NULL,
    "account_identity_id" UUID NOT NULL,
    "line_no" INTEGER NOT NULL,
    "debit" DECIMAL(20,4) NOT NULL DEFAULT 0,
    "credit" DECIMAL(20,4) NOT NULL DEFAULT 0,
    "currency_code" TEXT,
    "foreign_amount" DECIMAL(20,4),
    "rate" DECIMAL(20,10),
    "party_ref" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "accounting_journal_line_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "accounting_journal_line_dimension" (
    "id" UUID NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "book_id" UUID NOT NULL,
    "line_id" UUID NOT NULL,
    "level_identity_id" UUID NOT NULL,
    "value_id" UUID NOT NULL,
    "level_ordinal" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "accounting_journal_line_dimension_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "accounting_posting_batch" (
    "id" UUID NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "book_id" UUID NOT NULL,
    "batch_key" TEXT NOT NULL,
    "correlation_id" TEXT NOT NULL,
    "kind" "PostingBatchKind" NOT NULL,
    "line_count" INTEGER NOT NULL,
    "total_debit" DECIMAL(20,4) NOT NULL,
    "total_credit" DECIMAL(20,4) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "accounting_posting_batch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "accounting_posting_result" (
    "id" UUID NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "book_id" UUID NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "status" "PostingResultStatus" NOT NULL,
    "entry_id" UUID,
    "error_code" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "last_attempt_at" TIMESTAMPTZ(6),
    "next_attempt_at" TIMESTAMPTZ(6),
    "source_context" TEXT,
    "source_document_id" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "accounting_posting_result_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "accounting_reversal" (
    "id" UUID NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "book_id" UUID NOT NULL,
    "reversed_entry_id" UUID NOT NULL,
    "reversal_entry_id" UUID NOT NULL,
    "reason" TEXT NOT NULL,
    "reversed_by_user_id" TEXT NOT NULL,
    "reversed_at" TIMESTAMPTZ(6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "accounting_reversal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "accounting_adjustment" (
    "id" UUID NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "book_id" UUID NOT NULL,
    "subject_entry_id" UUID NOT NULL,
    "adjustment_entry_id" UUID NOT NULL,
    "seq" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "approval_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "accounting_adjustment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "accounting_opening_balance_document" (
    "id" UUID NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "book_id" UUID NOT NULL,
    "fiscal_year_id" UUID NOT NULL,
    "status" "OpeningBalanceStatus" NOT NULL,
    "prepared_by_user_id" TEXT NOT NULL,
    "approved_by_user_id" TEXT,
    "approved_at" TIMESTAMPTZ(6),
    "reconciled_at" TIMESTAMPTZ(6),
    "reconciliation_difference" DECIMAL(20,4) NOT NULL,
    "difference_classification" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "accounting_opening_balance_document_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "accounting_opening_balance_line" (
    "id" UUID NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "book_id" UUID NOT NULL,
    "document_id" UUID NOT NULL,
    "account_identity_id" UUID NOT NULL,
    "dimension_key" TEXT NOT NULL,
    "debit" DECIMAL(20,4) NOT NULL DEFAULT 0,
    "credit" DECIMAL(20,4) NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "accounting_opening_balance_line_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "accounting_account_reference" (
    "tenant_id" TEXT NOT NULL,
    "account_identity_id" UUID NOT NULL,
    "chart_version_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "tier_ordinal" INTEGER NOT NULL,
    "is_posting_capable" BOOLEAN NOT NULL,
    "is_control" BOOLEAN NOT NULL,
    "normal_balance" TEXT NOT NULL,
    "refreshed_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "accounting_account_reference_pkey" PRIMARY KEY ("tenant_id","account_identity_id")
);

-- CreateTable
CREATE TABLE "accounting_dimension_reference" (
    "tenant_id" TEXT NOT NULL,
    "dimension_value_id" UUID NOT NULL,
    "level_identity_id" UUID NOT NULL,
    "level_ordinal" INTEGER NOT NULL,
    "code" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "value_kind" TEXT NOT NULL,
    "parent_value_id" UUID,
    "refreshed_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "accounting_dimension_reference_pkey" PRIMARY KEY ("tenant_id","dimension_value_id")
);

-- CreateTable
CREATE TABLE "accounting_ledger_balance_projection" (
    "id" UUID NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "book_id" UUID NOT NULL,
    "period_id" UUID NOT NULL,
    "account_identity_id" UUID NOT NULL,
    "dimension_key" TEXT NOT NULL,
    "debit_total" DECIMAL(20,4) NOT NULL,
    "credit_total" DECIMAL(20,4) NOT NULL,
    "line_count" BIGINT NOT NULL,
    "rebuilt_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "accounting_ledger_balance_projection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "accounting_approval" (
    "id" UUID NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "book_id" UUID,
    "subject_type" "ApprovalSubjectType" NOT NULL,
    "subject_id" UUID NOT NULL,
    "seq" INTEGER NOT NULL,
    "decision" "ApprovalDecision" NOT NULL,
    "prepared_by_user_id" TEXT NOT NULL,
    "approver_user_id" TEXT NOT NULL,
    "decided_at" TIMESTAMPTZ(6) NOT NULL,
    "reason" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "accounting_approval_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "accounting_outbox" (
    "id" UUID NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "book_id" UUID,
    "audit_id" UUID NOT NULL,
    "payload" JSONB NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "accounting_outbox_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "accounting_legal_entity_tenant_id_code_key" ON "accounting_legal_entity"("tenant_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "accounting_book_tenant_id_legal_entity_id_framework_key" ON "accounting_book"("tenant_id", "legal_entity_id", "framework");

-- CreateIndex
CREATE UNIQUE INDEX "accounting_fiscal_year_tenant_id_book_id_year_label_key" ON "accounting_fiscal_year"("tenant_id", "book_id", "year_label");

-- CreateIndex
CREATE UNIQUE INDEX "accounting_period_tenant_id_book_id_period_number_key" ON "accounting_period"("tenant_id", "book_id", "period_number");

-- CreateIndex
CREATE UNIQUE INDEX "accounting_currency_tenant_id_iso_code_key" ON "accounting_currency"("tenant_id", "iso_code");

-- CreateIndex
CREATE INDEX "accounting_exchange_rate_tenant_id_book_id_from_code_to_cod_idx" ON "accounting_exchange_rate"("tenant_id", "book_id", "from_code", "to_code", "effective_date" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "accounting_exchange_rate_tenant_id_book_id_from_code_to_cod_key" ON "accounting_exchange_rate"("tenant_id", "book_id", "from_code", "to_code", "rate_type", "effective_date");

-- CreateIndex
CREATE UNIQUE INDEX "accounting_journal_tenant_id_book_id_code_key" ON "accounting_journal"("tenant_id", "book_id", "code");

-- CreateIndex
CREATE INDEX "accounting_journal_entry_tenant_id_book_id_business_date_idx" ON "accounting_journal_entry"("tenant_id", "book_id", "business_date");

-- CreateIndex
CREATE INDEX "accounting_journal_entry_tenant_id_book_id_period_id_status_idx" ON "accounting_journal_entry"("tenant_id", "book_id", "period_id", "status");

-- CreateIndex
CREATE INDEX "accounting_journal_entry_tenant_id_book_id_period_id_idx" ON "accounting_journal_entry"("tenant_id", "book_id", "period_id");

-- CreateIndex
CREATE UNIQUE INDEX "accounting_journal_entry_tenant_id_book_id_journal_id_entry_key" ON "accounting_journal_entry"("tenant_id", "book_id", "journal_id", "entry_number");

-- CreateIndex
CREATE UNIQUE INDEX "accounting_journal_entry_tenant_id_book_id_idempotency_key_key" ON "accounting_journal_entry"("tenant_id", "book_id", "idempotency_key");

-- CreateIndex
CREATE INDEX "accounting_journal_line_tenant_id_book_id_account_identity__idx" ON "accounting_journal_line"("tenant_id", "book_id", "account_identity_id", "period_id");

-- CreateIndex
CREATE INDEX "accounting_journal_line_tenant_id_period_id_account_identit_idx" ON "accounting_journal_line"("tenant_id", "period_id", "account_identity_id");

-- CreateIndex
CREATE INDEX "accounting_journal_line_tenant_id_entry_id_idx" ON "accounting_journal_line"("tenant_id", "entry_id");

-- CreateIndex
CREATE UNIQUE INDEX "accounting_journal_line_tenant_id_entry_id_line_no_key" ON "accounting_journal_line"("tenant_id", "entry_id", "line_no");

-- CreateIndex
CREATE INDEX "accounting_journal_line_dimension_tenant_id_level_identity__idx" ON "accounting_journal_line_dimension"("tenant_id", "level_identity_id", "value_id");

-- CreateIndex
CREATE UNIQUE INDEX "accounting_journal_line_dimension_tenant_id_line_id_level_o_key" ON "accounting_journal_line_dimension"("tenant_id", "line_id", "level_ordinal");

-- CreateIndex
CREATE UNIQUE INDEX "accounting_posting_batch_tenant_id_book_id_batch_key_key" ON "accounting_posting_batch"("tenant_id", "book_id", "batch_key");

-- CreateIndex
CREATE UNIQUE INDEX "accounting_posting_batch_tenant_id_book_id_correlation_id_key" ON "accounting_posting_batch"("tenant_id", "book_id", "correlation_id");

-- CreateIndex
CREATE UNIQUE INDEX "accounting_posting_result_tenant_id_book_id_idempotency_key_key" ON "accounting_posting_result"("tenant_id", "book_id", "idempotency_key");

-- CreateIndex
CREATE UNIQUE INDEX "accounting_reversal_tenant_id_book_id_reversed_entry_id_key" ON "accounting_reversal"("tenant_id", "book_id", "reversed_entry_id");

-- CreateIndex
CREATE UNIQUE INDEX "accounting_adjustment_tenant_id_book_id_subject_entry_id_se_key" ON "accounting_adjustment"("tenant_id", "book_id", "subject_entry_id", "seq");

-- CreateIndex
CREATE UNIQUE INDEX "accounting_opening_balance_document_tenant_id_book_id_fisca_key" ON "accounting_opening_balance_document"("tenant_id", "book_id", "fiscal_year_id");

-- CreateIndex
CREATE UNIQUE INDEX "accounting_opening_balance_line_tenant_id_document_id_accou_key" ON "accounting_opening_balance_line"("tenant_id", "document_id", "account_identity_id", "dimension_key");

-- CreateIndex
CREATE INDEX "accounting_account_reference_tenant_id_refreshed_at_idx" ON "accounting_account_reference"("tenant_id", "refreshed_at");

-- CreateIndex
CREATE UNIQUE INDEX "accounting_ledger_balance_projection_tenant_id_book_id_peri_key" ON "accounting_ledger_balance_projection"("tenant_id", "book_id", "period_id", "account_identity_id", "dimension_key");

-- CreateIndex
CREATE UNIQUE INDEX "accounting_approval_tenant_id_subject_type_subject_id_seq_key" ON "accounting_approval"("tenant_id", "subject_type", "subject_id", "seq");

-- CreateIndex
CREATE UNIQUE INDEX "accounting_outbox_tenant_id_audit_id_key" ON "accounting_outbox"("tenant_id", "audit_id");

-- AddForeignKey
ALTER TABLE "accounting_book" ADD CONSTRAINT "accounting_book_legal_entity_id_fkey" FOREIGN KEY ("legal_entity_id") REFERENCES "accounting_legal_entity"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "accounting_fiscal_year" ADD CONSTRAINT "accounting_fiscal_year_book_id_fkey" FOREIGN KEY ("book_id") REFERENCES "accounting_book"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "accounting_period" ADD CONSTRAINT "accounting_period_fiscal_year_id_fkey" FOREIGN KEY ("fiscal_year_id") REFERENCES "accounting_fiscal_year"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "accounting_exchange_rate" ADD CONSTRAINT "accounting_exchange_rate_book_id_fkey" FOREIGN KEY ("book_id") REFERENCES "accounting_book"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "accounting_journal" ADD CONSTRAINT "accounting_journal_book_id_fkey" FOREIGN KEY ("book_id") REFERENCES "accounting_book"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "accounting_document_counter" ADD CONSTRAINT "accounting_document_counter_journal_id_fkey" FOREIGN KEY ("journal_id") REFERENCES "accounting_journal"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "accounting_journal_entry" ADD CONSTRAINT "accounting_journal_entry_book_id_fkey" FOREIGN KEY ("book_id") REFERENCES "accounting_book"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "accounting_journal_entry" ADD CONSTRAINT "accounting_journal_entry_journal_id_fkey" FOREIGN KEY ("journal_id") REFERENCES "accounting_journal"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "accounting_journal_entry" ADD CONSTRAINT "accounting_journal_entry_period_id_fkey" FOREIGN KEY ("period_id") REFERENCES "accounting_period"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "accounting_journal_entry" ADD CONSTRAINT "accounting_journal_entry_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "accounting_posting_batch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "accounting_journal_line" ADD CONSTRAINT "accounting_journal_line_entry_id_fkey" FOREIGN KEY ("entry_id") REFERENCES "accounting_journal_entry"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "accounting_journal_line_dimension" ADD CONSTRAINT "accounting_journal_line_dimension_line_id_fkey" FOREIGN KEY ("line_id") REFERENCES "accounting_journal_line"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "accounting_posting_result" ADD CONSTRAINT "accounting_posting_result_entry_id_fkey" FOREIGN KEY ("entry_id") REFERENCES "accounting_journal_entry"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "accounting_reversal" ADD CONSTRAINT "accounting_reversal_reversed_entry_id_fkey" FOREIGN KEY ("reversed_entry_id") REFERENCES "accounting_journal_entry"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "accounting_reversal" ADD CONSTRAINT "accounting_reversal_reversal_entry_id_fkey" FOREIGN KEY ("reversal_entry_id") REFERENCES "accounting_journal_entry"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "accounting_adjustment" ADD CONSTRAINT "accounting_adjustment_subject_entry_id_fkey" FOREIGN KEY ("subject_entry_id") REFERENCES "accounting_journal_entry"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "accounting_adjustment" ADD CONSTRAINT "accounting_adjustment_adjustment_entry_id_fkey" FOREIGN KEY ("adjustment_entry_id") REFERENCES "accounting_journal_entry"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "accounting_adjustment" ADD CONSTRAINT "accounting_adjustment_approval_id_fkey" FOREIGN KEY ("approval_id") REFERENCES "accounting_approval"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "accounting_opening_balance_line" ADD CONSTRAINT "accounting_opening_balance_line_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "accounting_opening_balance_document"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- THE `CHECK` CLASSES (`14` §F§5.1) — HAND-WRITTEN, because Prisma cannot express a `CHECK`.
--
-- EIGHT CONTRACT CLASSES, and class 1 covers TWO tables, which is why eight classes are
-- more than eight clauses. Nothing here is claimed to enforce an invariant that a
-- single-row `CHECK` cannot see: the cross-row equality `INV-15` requires is NOT here,
-- and is not claimed (`19` §P§13.6).
-- ---------------------------------------------------------------------------

-- Class 1 — journal-line amount checks (`INV-16` / `CD-16`): no negative side, never both.
ALTER TABLE "accounting_journal_line" ADD CONSTRAINT "accounting_journal_line_debit_non_negative_check" CHECK ("debit" >= 0);
ALTER TABLE "accounting_journal_line" ADD CONSTRAINT "accounting_journal_line_credit_non_negative_check" CHECK ("credit" >= 0);
ALTER TABLE "accounting_journal_line" ADD CONSTRAINT "accounting_journal_line_single_side_check" CHECK (NOT ("debit" <> 0 AND "credit" <> 0));

-- Class 2 — opening-balance-line amount checks: the SAME rule on the opening-balance side.
ALTER TABLE "accounting_opening_balance_line" ADD CONSTRAINT "accounting_opening_balance_line_debit_non_negative_check" CHECK ("debit" >= 0);
ALTER TABLE "accounting_opening_balance_line" ADD CONSTRAINT "accounting_opening_balance_line_credit_non_negative_check" CHECK ("credit" >= 0);
ALTER TABLE "accounting_opening_balance_line" ADD CONSTRAINT "accounting_opening_balance_line_single_side_check" CHECK (NOT ("debit" <> 0 AND "credit" <> 0));

-- Class 3 — a fiscal year is a range.
ALTER TABLE "accounting_fiscal_year" ADD CONSTRAINT "accounting_fiscal_year_range_check" CHECK ("start_date" < "end_date");

-- Class 4 — a period is a (possibly single-day) range.
ALTER TABLE "accounting_period" ADD CONSTRAINT "accounting_period_range_check" CHECK ("start_date" <= "end_date");

-- Class 5 — a rate is never zero or negative (`INV-25`).
ALTER TABLE "accounting_exchange_rate" ADD CONSTRAINT "accounting_exchange_rate_positive_check" CHECK ("rate" > 0);

-- Class 6 — THE SoD RULE AS A DATABASE FACT (`SOD-01`): self-approval is IMPOSSIBLE.
ALTER TABLE "accounting_approval" ADD CONSTRAINT "accounting_approval_separation_of_duties_check" CHECK ("prepared_by_user_id" IS DISTINCT FROM "approver_user_id");

-- Class 7 — `INV-L7`: a SYSTEM-generated entry always names its source; only a MANUAL entry
-- may leave the provenance columns empty.
ALTER TABLE "accounting_journal_entry" ADD CONSTRAINT "accounting_journal_entry_provenance_check" CHECK (
  "entry_type" = 'MANUAL'
  OR (
    "source_context" IS NOT NULL
    AND "source_type" IS NOT NULL
    AND "source_id" IS NOT NULL
    AND "source_state" IS NOT NULL
    AND "rule_version" IS NOT NULL
  )
);

-- Class 8 — `INV-L8` / `INV-24`: no silent `1`. A line that names a currency must carry its
-- rate snapshot. (The contract's wording is "when the line's currency differs from the book's
-- functional currency"; a book's functional currency lives in ANOTHER ROW, which a `CHECK`
-- cannot read, so the enforceable single-row form is recorded here and the cross-row half
-- stays a trusted service-level assertion — stated, not claimed.)
ALTER TABLE "accounting_journal_line" ADD CONSTRAINT "accounting_journal_line_rate_snapshot_check" CHECK ("currency_code" IS NULL OR "rate" IS NOT NULL);

-- Class 9 of the contract's row 8 (`DR-09`): an opening balance cannot hide a difference —
-- the difference is present, and is zero or explicitly classified.
ALTER TABLE "accounting_opening_balance_document" ADD CONSTRAINT "accounting_opening_balance_document_difference_check" CHECK (
  "reconciliation_difference" IS NOT NULL
  AND ("reconciliation_difference" = 0 OR "difference_classification" IS NOT NULL)
);

-- ---------------------------------------------------------------------------
-- THE TWO PARTIAL INDEXES PRISMA CANNOT DECLARE (`14` §F§6).
-- I-08 first, so that I-05 — the index that closes the draft race — is the LAST statement
-- of this file (M-3).
-- ---------------------------------------------------------------------------

-- I-08 — the accounting sweeper's "what is due now?". It must not scan accepted rows.
CREATE INDEX "accounting_posting_result_i08_sweeper_idx" ON "accounting_posting_result" ("tenant_id", "status", "next_attempt_at") WHERE "status" IN ('PENDING', 'REJECTED');

-- I-05 — the open-draft / unposted work lists. THE LAST STATEMENT OF THE MIGRATION (M-3).
CREATE INDEX "accounting_journal_entry_i05_open_draft_idx" ON "accounting_journal_entry" ("tenant_id", "book_id", "status") WHERE "status" <> 'POSTED';
