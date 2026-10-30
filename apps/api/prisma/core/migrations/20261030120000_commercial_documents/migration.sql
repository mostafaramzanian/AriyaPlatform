-- PHASE 8.4 — commercial documents: proposals, pro forma invoices, their lines, their
-- lifecycle log, and the numbering sequence that makes a concurrent issuance safe.
--
-- WHY THIS FILE IS HAND-WRITTEN AND NOT `prisma migrate dev` OUTPUT — the same two
-- reasons PHASE 8.2 recorded for its own migration (docs/reports/PHASE-8.2-...md §12):
--
--   1. `prisma migrate diff` against this development database reports differences that
--      belong to other people's in-flight work (a `LetterSignature` table, `tsvector`
--      defaults, `@default(uuid())` versus database defaults). A generated script would
--      carry that work into this phase's migration, and `migrate dev` would offer to
--      RESET a database holding it.
--   2. The CHECK constraints and the freeze trigger below cannot be expressed in a Prisma
--      datamodel at all, so this file would be edited after generation regardless.
--
-- WHAT IT DOES: creates three enum types and four tables, all ADDITIVE. It alters no
-- existing table, adds one column-free back-relation to `PricingEstimate` (a Prisma
-- relation, not a column), and drops nothing. `migrate status` reports the history as up
-- to date both before and after applying it.
--
-- WHAT THE DATABASE ITSELF ENFORCES (not the service):
--   * a document is EITHER unnumbered and unissued, OR numbered, issued, dated and
--     carrying an artifact — never a half-issued row;
--   * an issued document's terms, amounts and artifact hash can never be UPDATEd, and
--     the update is refused by the trigger rather than by a service that might forget;
--   * an issued document can never be DELETEd (a draft or a cancelled one can);
--   * amounts are non-negative, the currency scale is 0..4, a line quantity is positive,
--     a bucket is one of the two buckets, an event always changes the status;
--   * a document number is unique per document type, and a sequence scope is unique.

-- CreateEnum
CREATE TYPE "CommercialDocumentType" AS ENUM ('COMMERCIAL_PROPOSAL', 'PRO_FORMA_INVOICE');
CREATE TYPE "CommercialDocumentStatus" AS ENUM ('DRAFT', 'PENDING_REVIEW', 'APPROVED', 'ISSUED', 'ACCEPTED', 'REJECTED', 'EXPIRED', 'CANCELLED');
CREATE TYPE "CommercialDocumentActorType" AS ENUM ('STAFF', 'CUSTOMER', 'SYSTEM');

-- CreateTable: the numbering sequence. One row per (type, year); `FOR UPDATE` on this
-- row inside the issuing transaction is what serialises concurrent issuances (§6).
CREATE TABLE "CommercialDocumentNumberSequence" (
    "scope" TEXT NOT NULL,
    "lastNumber" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CommercialDocumentNumberSequence_pkey" PRIMARY KEY ("scope"),
    CONSTRAINT "CommercialDocumentNumberSequence_last_number_non_negative" CHECK ("lastNumber" >= 0)
);

-- CreateTable: the document itself.
CREATE TABLE "CommercialDocument" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT,
    "documentType" "CommercialDocumentType" NOT NULL,
    "status" "CommercialDocumentStatus" NOT NULL DEFAULT 'DRAFT',
    "documentNumber" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "rootDocumentId" TEXT,
    "supersedesDocumentId" TEXT,
    "replacedByDocumentId" TEXT,
    "estimateId" TEXT NOT NULL,
    "catalogCode" TEXT NOT NULL,
    "catalogVersion" INTEGER NOT NULL,
    "engineVersion" TEXT NOT NULL,
    "formulaVersion" TEXT NOT NULL,
    "currencyCode" TEXT NOT NULL,
    "currencyScale" INTEGER NOT NULL,
    "contractMonths" INTEGER NOT NULL,
    "recurrence" "PricingRecurrence" NOT NULL,
    "customerName" TEXT NOT NULL,
    "customerCompany" TEXT,
    "customerEmail" TEXT,
    "customerPhone" TEXT,
    "customerAddress" TEXT,
    "customerReference" TEXT,
    "notes" TEXT,
    "validUntil" DATE NOT NULL,
    "issueDate" DATE,
    "issuedAt" TIMESTAMP(3),
    "subtotalAmount" DECIMAL(18,4) NOT NULL,
    "discountAmount" DECIMAL(18,4) NOT NULL,
    "taxAmount" DECIMAL(18,4) NOT NULL,
    "oneTimeTotal" DECIMAL(18,4) NOT NULL,
    "recurringMonthlyTotal" DECIMAL(18,4) NOT NULL,
    "recurringAnnualTotal" DECIMAL(18,4) NOT NULL,
    "firstYearTotal" DECIMAL(18,4) NOT NULL,
    "taxLinesApplied" INTEGER NOT NULL DEFAULT 0,
    "pdfObjectKey" TEXT,
    "pdfSha256" TEXT,
    "pdfBytes" INTEGER,
    "pdfGeneratedAt" TIMESTAMP(3),
    "pdfRendererVersion" TEXT,
    "createdByActorId" TEXT,
    "approvedByActorId" TEXT,
    "issuedByActorId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CommercialDocument_pkey" PRIMARY KEY ("id"),

    -- THE CENTRAL CONSTRAINT OF THIS PHASE. A row is EITHER a working paper (no number,
    -- no issue date, no artifact, still editable by the lifecycle) OR an issued document
    -- (numbered, dated, and pointing at bytes that exist). A half-issued document — the
    -- state in which a customer has a number but no PDF — is unrepresentable.
    CONSTRAINT "CommercialDocument_issued_consistency" CHECK (
        ("status" IN ('DRAFT', 'PENDING_REVIEW', 'APPROVED', 'CANCELLED')
            AND "documentNumber" IS NULL AND "issuedAt" IS NULL AND "issueDate" IS NULL
            AND "pdfObjectKey" IS NULL AND "pdfSha256" IS NULL)
        OR
        ("status" IN ('ISSUED', 'ACCEPTED', 'REJECTED', 'EXPIRED')
            AND "documentNumber" IS NOT NULL AND "issuedAt" IS NOT NULL AND "issueDate" IS NOT NULL
            AND "pdfObjectKey" IS NOT NULL AND "pdfSha256" IS NOT NULL)
    ),

    CONSTRAINT "CommercialDocument_currency_scale_range" CHECK ("currencyScale" >= 0 AND "currencyScale" <= 4),
    CONSTRAINT "CommercialDocument_contract_months_range" CHECK ("contractMonths" >= 1 AND "contractMonths" <= 120),
    CONSTRAINT "CommercialDocument_amounts_non_negative" CHECK (
        "subtotalAmount" >= 0 AND "discountAmount" >= 0 AND "taxAmount" >= 0 AND
        "oneTimeTotal" >= 0 AND "recurringMonthlyTotal" >= 0 AND
        "recurringAnnualTotal" >= 0 AND "firstYearTotal" >= 0
    ),
    CONSTRAINT "CommercialDocument_tax_lines_applied_non_negative" CHECK ("taxLinesApplied" >= 0),
    -- The offer cannot end before it was issued.
    CONSTRAINT "CommercialDocument_validity_window" CHECK ("issueDate" IS NULL OR "validUntil" >= "issueDate"),
    CONSTRAINT "CommercialDocument_version_positive" CHECK ("version" >= 1)
);

-- CreateIndex
CREATE UNIQUE INDEX "CommercialDocument_documentType_documentNumber_key" ON "CommercialDocument"("documentType", "documentNumber");
CREATE INDEX "CommercialDocument_tenantId_status_createdAt_idx" ON "CommercialDocument"("tenantId", "status", "createdAt");
CREATE INDEX "CommercialDocument_estimateId_idx" ON "CommercialDocument"("estimateId");
CREATE INDEX "CommercialDocument_rootDocumentId_idx" ON "CommercialDocument"("rootDocumentId");

-- CreateTable: the priced lines, copied from the snapshot at creation.
CREATE TABLE "CommercialDocumentLine" (
    "id" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "lineNumber" INTEGER NOT NULL,
    "refCode" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "chargeModel" TEXT NOT NULL,
    "bucket" TEXT NOT NULL,
    "recurrence" TEXT NOT NULL,
    "quantity" DECIMAL(18,4) NOT NULL,
    "unitPrice" DECIMAL(18,4) NOT NULL,
    "includedUsers" INTEGER NOT NULL DEFAULT 0,
    "unitLabel" TEXT,
    "lineTotal" DECIMAL(18,4) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CommercialDocumentLine_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "CommercialDocumentLine_line_number_positive" CHECK ("lineNumber" >= 1),
    -- THE TWO BUCKETS ARE THE ONLY TWO, and the constraint says so rather than trusting
    -- a service constant: one-time and recurring amounts must never be merged (§10).
    CONSTRAINT "CommercialDocumentLine_bucket_valid" CHECK ("bucket" IN ('ONE_TIME', 'RECURRING')),
    CONSTRAINT "CommercialDocumentLine_recurrence_valid" CHECK ("recurrence" IN ('NONE', 'MONTHLY', 'ANNUAL')),
    -- A line is a quantity of something: zero is not a line, and a negative one is a credit
    -- this phase does not model.
    CONSTRAINT "CommercialDocumentLine_quantity_positive" CHECK ("quantity" > 0),
    CONSTRAINT "CommercialDocumentLine_amounts_non_negative" CHECK ("unitPrice" >= 0 AND "lineTotal" >= 0)
);

CREATE UNIQUE INDEX "CommercialDocumentLine_documentId_lineNumber_key" ON "CommercialDocumentLine"("documentId", "lineNumber");
CREATE INDEX "CommercialDocumentLine_documentId_bucket_idx" ON "CommercialDocumentLine"("documentId", "bucket");

-- CreateTable: the lifecycle log (§12).
CREATE TABLE "CommercialDocumentEvent" (
    "id" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "fromStatus" "CommercialDocumentStatus",
    "toStatus" "CommercialDocumentStatus" NOT NULL,
    "actorType" "CommercialDocumentActorType" NOT NULL,
    "actorId" TEXT,
    "action" TEXT NOT NULL,
    "note" TEXT,
    "platformAuditWritten" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CommercialDocumentEvent_pkey" PRIMARY KEY ("id"),
    -- An event that changes nothing is not an event. The creating event is the exception
    -- by construction: its `fromStatus` is NULL.
    CONSTRAINT "CommercialDocumentEvent_changes_status" CHECK ("fromStatus" IS NULL OR "fromStatus" <> "toStatus")
);

CREATE INDEX "CommercialDocumentEvent_documentId_createdAt_idx" ON "CommercialDocumentEvent"("documentId", "createdAt");

-- AddForeignKey
-- RESTRICT, and this is the point of the constraint: the snapshot that priced a document
-- can never be deleted out from under it, so the amounts a customer was shown remain
-- explicable (§4). The snapshot is already append-only, so this adds no writability.
ALTER TABLE "CommercialDocument" ADD CONSTRAINT "CommercialDocument_estimateId_fkey" FOREIGN KEY ("estimateId") REFERENCES "PricingEstimate"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CommercialDocumentLine" ADD CONSTRAINT "CommercialDocumentLine_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "CommercialDocument"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CommercialDocumentEvent" ADD CONSTRAINT "CommercialDocumentEvent_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "CommercialDocument"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- An issued document's TERMS AND ARTIFACT ARE IMMUTABLE, enforced by the database.
--
-- WHY A TRIGGER AND NOT A SERVICE GUARD. §5 says an issued document must not be silently
-- edited and that a change is a new version. A service guard protects the paths that go
-- through the service; this trigger protects the ROW — a maintenance script, a future
-- module, or a careless `UPDATE ... SET "oneTimeTotal"` cannot rewrite what a customer
-- holds. Only four columns may still change after issuance: `status` (the customer's
-- decision), `replacedByDocumentId` (set when a new version supersedes it), `notes`
-- (an operator's annotation) and `updatedAt`.
CREATE FUNCTION "CommercialDocument_freeze_issued_terms"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."status" IN ('ISSUED', 'ACCEPTED', 'REJECTED', 'EXPIRED') THEN
    IF
      NEW."tenantId" IS DISTINCT FROM OLD."tenantId"
      OR NEW."documentType" IS DISTINCT FROM OLD."documentType"
      OR NEW."documentNumber" IS DISTINCT FROM OLD."documentNumber"
      OR NEW."version" IS DISTINCT FROM OLD."version"
      OR NEW."rootDocumentId" IS DISTINCT FROM OLD."rootDocumentId"
      OR NEW."supersedesDocumentId" IS DISTINCT FROM OLD."supersedesDocumentId"
      OR NEW."estimateId" IS DISTINCT FROM OLD."estimateId"
      OR NEW."catalogCode" IS DISTINCT FROM OLD."catalogCode"
      OR NEW."catalogVersion" IS DISTINCT FROM OLD."catalogVersion"
      OR NEW."engineVersion" IS DISTINCT FROM OLD."engineVersion"
      OR NEW."formulaVersion" IS DISTINCT FROM OLD."formulaVersion"
      OR NEW."currencyCode" IS DISTINCT FROM OLD."currencyCode"
      OR NEW."currencyScale" IS DISTINCT FROM OLD."currencyScale"
      OR NEW."contractMonths" IS DISTINCT FROM OLD."contractMonths"
      OR NEW."recurrence" IS DISTINCT FROM OLD."recurrence"
      OR NEW."customerName" IS DISTINCT FROM OLD."customerName"
      OR NEW."customerCompany" IS DISTINCT FROM OLD."customerCompany"
      OR NEW."customerEmail" IS DISTINCT FROM OLD."customerEmail"
      OR NEW."customerPhone" IS DISTINCT FROM OLD."customerPhone"
      OR NEW."customerAddress" IS DISTINCT FROM OLD."customerAddress"
      OR NEW."customerReference" IS DISTINCT FROM OLD."customerReference"
      OR NEW."validUntil" IS DISTINCT FROM OLD."validUntil"
      OR NEW."issueDate" IS DISTINCT FROM OLD."issueDate"
      OR NEW."issuedAt" IS DISTINCT FROM OLD."issuedAt"
      OR NEW."subtotalAmount" IS DISTINCT FROM OLD."subtotalAmount"
      OR NEW."discountAmount" IS DISTINCT FROM OLD."discountAmount"
      OR NEW."taxAmount" IS DISTINCT FROM OLD."taxAmount"
      OR NEW."oneTimeTotal" IS DISTINCT FROM OLD."oneTimeTotal"
      OR NEW."recurringMonthlyTotal" IS DISTINCT FROM OLD."recurringMonthlyTotal"
      OR NEW."recurringAnnualTotal" IS DISTINCT FROM OLD."recurringAnnualTotal"
      OR NEW."firstYearTotal" IS DISTINCT FROM OLD."firstYearTotal"
      OR NEW."taxLinesApplied" IS DISTINCT FROM OLD."taxLinesApplied"
      OR NEW."pdfObjectKey" IS DISTINCT FROM OLD."pdfObjectKey"
      OR NEW."pdfSha256" IS DISTINCT FROM OLD."pdfSha256"
      OR NEW."pdfBytes" IS DISTINCT FROM OLD."pdfBytes"
      OR NEW."pdfGeneratedAt" IS DISTINCT FROM OLD."pdfGeneratedAt"
      OR NEW."pdfRendererVersion" IS DISTINCT FROM OLD."pdfRendererVersion"
      OR NEW."createdByActorId" IS DISTINCT FROM OLD."createdByActorId"
      OR NEW."approvedByActorId" IS DISTINCT FROM OLD."approvedByActorId"
      OR NEW."issuedByActorId" IS DISTINCT FROM OLD."issuedByActorId"
    THEN
      RAISE EXCEPTION 'core_db."CommercialDocument" % is % (PHASE 8.4): its terms and its issued artifact are immutable, create a new version instead',
        OLD."id", OLD."status"
        USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "CommercialDocument_freeze_issued_terms"
  BEFORE UPDATE ON "CommercialDocument"
  FOR EACH ROW EXECUTE FUNCTION "CommercialDocument_freeze_issued_terms"();

-- An issued document cannot be deleted; an abandoned draft or a cancelled one can.
CREATE FUNCTION "CommercialDocument_refuse_delete"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."status" NOT IN ('DRAFT', 'CANCELLED') THEN
    RAISE EXCEPTION 'core_db."CommercialDocument" % is % (PHASE 8.4): a document that reached this state is commercial history and cannot be deleted',
      OLD."id", OLD."status"
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN OLD;
END;
$$;

CREATE TRIGGER "CommercialDocument_no_delete_after_issue"
  BEFORE DELETE ON "CommercialDocument"
  FOR EACH ROW EXECUTE FUNCTION "CommercialDocument_refuse_delete"();

-- Lines and events are WRITE-ONCE. A line states what the snapshot priced; an event
-- states what happened. Neither is editable, so the history a PDF was generated from
-- cannot be rewritten after the fact.
CREATE FUNCTION "CommercialDocumentChild_reject_mutation"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only (PHASE 8.4): % was refused', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$;

CREATE TRIGGER "CommercialDocumentLine_append_only"
  BEFORE UPDATE OR DELETE ON "CommercialDocumentLine"
  FOR EACH ROW EXECUTE FUNCTION "CommercialDocumentChild_reject_mutation"();

CREATE TRIGGER "CommercialDocumentEvent_append_only"
  BEFORE UPDATE OR DELETE ON "CommercialDocumentEvent"
  FOR EACH ROW EXECUTE FUNCTION "CommercialDocumentChild_reject_mutation"();



