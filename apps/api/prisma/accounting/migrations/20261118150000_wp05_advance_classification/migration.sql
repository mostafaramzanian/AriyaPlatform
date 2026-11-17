-- WP-05 STEP E (`FL-029`) — `accounting_advance_classification_policy`: the versioned
-- per-book mapping that classifies derived subledger advances for balance-sheet
-- reporting (customer receipts -> customer-advances liability; supplier payments ->
-- supplier-advances asset). REPORTING CLASSIFICATION ONLY: no posting behaviour, no
-- enum change, no INSERT, no rewrite of any posted fact.

CREATE TABLE "accounting_advance_classification_policy" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" TEXT NOT NULL,
    "book_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "customer_advance_account_id" UUID NOT NULL,
    "supplier_advance_account_id" UUID NOT NULL,
    "created_by" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "accounting_advance_classification_policy_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "accounting_advance_classification_policy_tenant_book_version_key"
      UNIQUE ("tenant_id", "book_id", "version")
);

CREATE INDEX "accounting_advance_classification_policy_tenant_book_idx"
  ON "accounting_advance_classification_policy" ("tenant_id", "book_id");
