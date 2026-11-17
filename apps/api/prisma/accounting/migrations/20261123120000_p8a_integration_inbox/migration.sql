-- PHASE 8A — AC-INT-08: durable integration inbox for inventory movement events.
-- New table only; no enum change, no row write, no alteration of existing objects.

CREATE TABLE "accounting_integration_inbox" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" TEXT NOT NULL,
    "source_event_id" UUID NOT NULL,
    "event_type" VARCHAR(80) NOT NULL,
    "schema_version" VARCHAR(16) NOT NULL,
    "source_movement_id" UUID NOT NULL,
    "source_type" VARCHAR(64) NOT NULL,
    "source_id" VARCHAR(64) NOT NULL,
    "item_id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL,
    "payload" JSONB NOT NULL,
    "payload_digest" VARCHAR(128),
    "correlation_id" TEXT,
    "book_id" UUID,
    "journal_entry_id" UUID,
    "status" VARCHAR(24) NOT NULL DEFAULT 'RECEIVED',
    "failure_code" VARCHAR(64),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "last_error" TEXT,
    "next_retry_at" TIMESTAMPTZ(6),
    "claim_token" TEXT,
    "claimed_at" TIMESTAMPTZ(6),
    "processed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "accounting_integration_inbox_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "accounting_integration_inbox_event_key" UNIQUE ("tenant_id", "source_event_id")
);

CREATE INDEX "accounting_integration_inbox_status_idx" ON "accounting_integration_inbox" ("tenant_id", "status", "next_retry_at");
CREATE INDEX "accounting_integration_inbox_stream_idx" ON "accounting_integration_inbox" ("tenant_id", "item_id", "warehouse_id", "occurred_at");
