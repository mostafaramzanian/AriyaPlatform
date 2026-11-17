-- PHASE 8A — per-book delivery records for integration inbox events.
-- New table only; no enum change, no row write, no alteration of existing objects.

CREATE TABLE "accounting_integration_inbox_book" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" TEXT NOT NULL,
    "inbox_id" UUID NOT NULL,
    "source_event_id" UUID NOT NULL,
    "book_id" UUID NOT NULL,
    "policy_id" UUID NOT NULL,
    "policy_version" INTEGER NOT NULL,
    "method" VARCHAR(24) NOT NULL,
    "chart_version_id" UUID,
    "status" VARCHAR(24) NOT NULL DEFAULT 'PENDING',
    "failure_category" VARCHAR(24),
    "failure_code" VARCHAR(64),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "last_error" TEXT,
    "next_retry_at" TIMESTAMPTZ(6),
    "claim_token" TEXT,
    "claimed_at" TIMESTAMPTZ(6),
    "journal_entry_id" UUID,
    "replay_count" INTEGER NOT NULL DEFAULT 0,
    "replayed_by" TEXT,
    "replayed_at" TIMESTAMPTZ(6),
    "replay_reason" TEXT,
    "processed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "accounting_integration_inbox_book_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "accounting_inbox_book_unique" UNIQUE ("inbox_id", "book_id"),
    CONSTRAINT "accounting_integration_inbox_book_inbox_id_fkey" FOREIGN KEY ("inbox_id") REFERENCES "accounting_integration_inbox" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX "accounting_inbox_book_status_idx" ON "accounting_integration_inbox_book" ("tenant_id", "status", "next_retry_at");
CREATE INDEX "accounting_inbox_book_event_idx" ON "accounting_integration_inbox_book" ("tenant_id", "source_event_id");
