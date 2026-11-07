-- Phase SEARCH-15: transactional outbox for search-index freshness.
--
-- One pending work item per (sourceType, sourceKey, sourceId); written in the
-- SAME business transaction as the mutation, drained by the bounded relay with
-- retry/backoff, reconciled only as a backstop. See the `SearchIndexOutbox`
-- model comment in schema.prisma for the full contract.

CREATE TYPE "SearchIndexOutboxOp" AS ENUM (
  'REFRESH',
  'REMOVE'
);

CREATE TYPE "SearchIndexOutboxStatus" AS ENUM (
  'PENDING',
  'FAILED'
);

CREATE TABLE "SearchIndexOutbox" (
  "id" TEXT NOT NULL,
  "sourceType" "SearchSourceType" NOT NULL,
  "sourceKey" TEXT NOT NULL DEFAULT '',
  "sourceId" TEXT NOT NULL,
  "op" "SearchIndexOutboxOp" NOT NULL DEFAULT 'REFRESH',
  "status" "SearchIndexOutboxStatus" NOT NULL DEFAULT 'PENDING',
  "eventVersion" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "nextAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lastError" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "SearchIndexOutbox_pkey" PRIMARY KEY ("id")
);

-- The dedupe key: latest event upserts into one row, and a new business event
-- revives a FAILED row back to PENDING.
CREATE UNIQUE INDEX "SearchIndexOutbox_sourceType_sourceKey_sourceId_key"
  ON "SearchIndexOutbox"("sourceType", "sourceKey", "sourceId");

-- The relay's due-row scan.
CREATE INDEX "SearchIndexOutbox_status_nextAt_idx"
  ON "SearchIndexOutbox"("status", "nextAt");