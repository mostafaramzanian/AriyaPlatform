-- PHASE 8.2 — the vendor's price list: currencies, catalogues, versions, items,
-- discounts, taxes, and the append-only estimate snapshots.
--
-- WHY THIS FILE IS HAND-WRITTEN AND NOT `prisma migrate dev` OUTPUT. Two reasons,
-- both recorded in §12 of docs/reports/PHASE-8.2-SERVER-SIDE-PRICING-ENGINE.md:
--
--   1. `prisma migrate diff --from-schema-datasource prisma/core/schema.prisma`
--      against this development database reports differences that have nothing to
--      do with this phase (a `LetterSignature` table and `Letter.signatureId`
--      column the schema declares and no migration creates, `tsvector` defaults,
--      `TIMESTAMP(3)` precisions and `@default(uuid())` vs database defaults on
--      `AnnouncementAttachment.id`). Any generated script would therefore carry
--      other people's in-flight work into this phase's migration, and `migrate dev`
--      would offer to RESET a database that holds it.
--   2. The CHECK constraints and the immutability trigger below cannot be
--      expressed in a Prisma datamodel at all, so this file would be edited after
--      generation regardless.
--
-- WHAT IT DOES: creates ten enum types and seven tables, all ADDITIVE. It alters
-- no existing table and drops nothing. `migrate status` reports the history as up
-- to date (73 migrations) both before and after applying this one.
--
-- WHAT THE DATABASE ITSELF ENFORCES (not the service):
--   * a TENANT-scoped catalogue must name a tenant, a GLOBAL one must not;
--   * a PUBLISHED version must state when it starts;
--   * an effective window cannot end before it starts;
--   * a SUBSCRIPTION carries a period and a non-subscription does not;
--   * prices, discount values and tax rates are non-negative; a percentage
--     discount is a fraction; a tax rate is in [0, 1);
--   * a currency's scale fits the money columns;
--   * a `PricingEstimate` row can never be UPDATEd or DELETEd.

-- CreateEnum
CREATE TYPE "PricingCatalogScope" AS ENUM ('GLOBAL', 'TENANT');
CREATE TYPE "PricingVersionStatus" AS ENUM ('DRAFT', 'PUBLISHED', 'ARCHIVED');
CREATE TYPE "PricingItemKind" AS ENUM ('BASE_PACKAGE', 'MODULE', 'SERVICE', 'SUPPORT');
CREATE TYPE "PricingChargeModel" AS ENUM ('PERPETUAL', 'SUBSCRIPTION', 'ONE_TIME');
CREATE TYPE "PricingRecurrence" AS ENUM ('NONE', 'MONTHLY', 'ANNUAL');
CREATE TYPE "PricingQuantityBasis" AS ENUM ('FLAT', 'PER_LICENSED_USER');
CREATE TYPE "PricingDiscountKind" AS ENUM ('PERCENT', 'FIXED');
CREATE TYPE "PricingDiscountBase" AS ENUM ('ONE_TIME', 'RECURRING', 'ALL');
CREATE TYPE "PricingTaxBase" AS ENUM ('ONE_TIME', 'RECURRING', 'ALL');
CREATE TYPE "PricingEstimateSource" AS ENUM ('PUBLIC', 'INTERNAL');

-- CreateTable
CREATE TABLE "PricingCurrency" (
    "code" TEXT NOT NULL,
    "scale" INTEGER NOT NULL,
    "displayName" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PricingCurrency_pkey" PRIMARY KEY ("code"),
    CONSTRAINT "PricingCurrency_scale_range" CHECK ("scale" >= 0 AND "scale" <= 4)
);

CREATE TABLE "PricingCatalog" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "scope" "PricingCatalogScope" NOT NULL DEFAULT 'GLOBAL',
    "tenantId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PricingCatalog_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "PricingCatalog_scope_tenant_consistent" CHECK (
        ("scope" = 'GLOBAL' AND "tenantId" IS NULL) OR
        ("scope" = 'TENANT' AND "tenantId" IS NOT NULL)
    )
);

CREATE TABLE "PricingCatalogVersion" (
    "id" TEXT NOT NULL,
    "catalogId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "status" "PricingVersionStatus" NOT NULL DEFAULT 'DRAFT',
    "currencyCode" TEXT NOT NULL,
    "roundingMode" TEXT NOT NULL DEFAULT 'HALF_UP',
    "effectiveFrom" TIMESTAMP(3),
    "effectiveTo" TIMESTAMP(3),
    "publishedAt" TIMESTAMP(3),
    "publishedBy" TEXT,
    "archivedAt" TIMESTAMP(3),
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PricingCatalogVersion_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "PricingCatalogVersion_publish_requires_effective_from" CHECK (
        "status" <> 'PUBLISHED' OR "effectiveFrom" IS NOT NULL
    ),
    CONSTRAINT "PricingCatalogVersion_effective_window" CHECK (
        "effectiveTo" IS NULL OR "effectiveFrom" IS NULL OR "effectiveTo" > "effectiveFrom"
    ),
    CONSTRAINT "PricingCatalogVersion_published_has_approval" CHECK (
        "status" <> 'PUBLISHED' OR ("publishedAt" IS NOT NULL AND "publishedBy" IS NOT NULL)
    )
);

CREATE TABLE "PricingItem" (
    "id" TEXT NOT NULL,
    "versionId" TEXT NOT NULL,
    "kind" "PricingItemKind" NOT NULL,
    "refCode" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "chargeModel" "PricingChargeModel" NOT NULL,
    "recurrence" "PricingRecurrence" NOT NULL DEFAULT 'NONE',
    "quantityBasis" "PricingQuantityBasis" NOT NULL DEFAULT 'FLAT',
    "unitPrice" DECIMAL(18,4) NOT NULL,
    "includedUsers" INTEGER NOT NULL DEFAULT 0,
    "minUsers" INTEGER,
    "maxUsers" INTEGER,
    "unitLabel" TEXT,
    "requiresRefs" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PricingItem_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "PricingItem_price_non_negative" CHECK ("unitPrice" >= 0),
    CONSTRAINT "PricingItem_included_users_non_negative" CHECK ("includedUsers" >= 0),
    CONSTRAINT "PricingItem_user_bounds_ordered" CHECK (
        "minUsers" IS NULL OR "maxUsers" IS NULL OR "maxUsers" >= "minUsers"
    ),
    CONSTRAINT "PricingItem_min_users_positive" CHECK ("minUsers" IS NULL OR "minUsers" >= 1),
    CONSTRAINT "PricingItem_recurrence_matches_charge_model" CHECK (
        ("chargeModel" = 'SUBSCRIPTION' AND "recurrence" IN ('MONTHLY', 'ANNUAL')) OR
        ("chargeModel" <> 'SUBSCRIPTION' AND "recurrence" = 'NONE')
    ),
    CONSTRAINT "PricingItem_ref_code_format" CHECK ("refCode" ~ '^[a-z0-9][a-z0-9._-]{1,63}$')
);

CREATE TABLE "PricingDiscount" (
    "id" TEXT NOT NULL,
    "versionId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "kind" "PricingDiscountKind" NOT NULL,
    "value" DECIMAL(18,4) NOT NULL,
    "appliesTo" "PricingDiscountBase" NOT NULL DEFAULT 'ALL',
    "minUsers" INTEGER,
    "appliesToRefs" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PricingDiscount_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "PricingDiscount_value_non_negative" CHECK ("value" >= 0),
    -- A PERCENT row is a FRACTION (0.1250 = 12.5%), so it can never exceed 1.
    CONSTRAINT "PricingDiscount_percent_is_fraction" CHECK ("kind" <> 'PERCENT' OR "value" <= 1),
    CONSTRAINT "PricingDiscount_min_users_positive" CHECK ("minUsers" IS NULL OR "minUsers" >= 1)
);

CREATE TABLE "PricingTax" (
    "id" TEXT NOT NULL,
    "versionId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "rate" DECIMAL(9,6) NOT NULL,
    "appliesTo" "PricingTaxBase" NOT NULL DEFAULT 'ALL',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PricingTax_pkey" PRIMARY KEY ("id"),
    -- A rate, not an amount: 0.090000 = 9%, and 100% is not a tax.
    CONSTRAINT "PricingTax_rate_is_fraction" CHECK ("rate" >= 0 AND "rate" < 1)
);

CREATE TABLE "PricingEstimate" (
    "id" TEXT NOT NULL,
    "source" "PricingEstimateSource" NOT NULL,
    "tenantId" TEXT,
    "leadReference" TEXT,
    "catalogCode" TEXT NOT NULL,
    "catalogVersion" INTEGER NOT NULL,
    "catalogVersionId" TEXT,
    "currencyCode" TEXT NOT NULL,
    "currencyScale" INTEGER NOT NULL,
    "roundingMode" TEXT NOT NULL,
    "engineVersion" TEXT NOT NULL,
    "formulaVersion" TEXT NOT NULL,
    "requestFingerprint" TEXT NOT NULL,
    "input" JSONB NOT NULL,
    "lines" JSONB NOT NULL,
    "adjustments" JSONB NOT NULL,
    "assumptions" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "subtotalAmount" DECIMAL(18,4) NOT NULL,
    "discountAmount" DECIMAL(18,4) NOT NULL,
    "taxAmount" DECIMAL(18,4) NOT NULL,
    "oneTimeTotal" DECIMAL(18,4) NOT NULL,
    "recurringMonthlyTotal" DECIMAL(18,4) NOT NULL,
    "recurringAnnualTotal" DECIMAL(18,4) NOT NULL,
    "firstYearTotal" DECIMAL(18,4) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PricingEstimate_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "PricingEstimate_currency_scale_range" CHECK ("currencyScale" >= 0 AND "currencyScale" <= 4),
    CONSTRAINT "PricingEstimate_amounts_non_negative" CHECK (
        "subtotalAmount" >= 0 AND "discountAmount" >= 0 AND "taxAmount" >= 0 AND
        "oneTimeTotal" >= 0 AND "recurringMonthlyTotal" >= 0 AND
        "recurringAnnualTotal" >= 0 AND "firstYearTotal" >= 0
    ),
    -- A PUBLIC estimate has no tenant and an INTERNAL one has exactly one: the
    -- two claims are different and this is the difference.
    CONSTRAINT "PricingEstimate_source_tenant_consistent" CHECK (
        ("source" = 'PUBLIC' AND "tenantId" IS NULL) OR
        ("source" = 'INTERNAL' AND "tenantId" IS NOT NULL)
    )
);

-- CreateIndex
CREATE INDEX "PricingCurrency_enabled_idx" ON "PricingCurrency"("enabled");

CREATE UNIQUE INDEX "PricingCatalog_code_key" ON "PricingCatalog"("code");
CREATE INDEX "PricingCatalog_scope_tenantId_idx" ON "PricingCatalog"("scope", "tenantId");

CREATE UNIQUE INDEX "PricingCatalogVersion_catalogId_version_key" ON "PricingCatalogVersion"("catalogId", "version");
-- Serves the version-selection query: "published versions of this catalogue that
-- are effective at this instant" is exactly this index's prefix.
CREATE INDEX "PricingCatalogVersion_catalogId_status_effectiveFrom_idx" ON "PricingCatalogVersion"("catalogId", "status", "effectiveFrom");
CREATE INDEX "PricingCatalogVersion_status_effectiveFrom_idx" ON "PricingCatalogVersion"("status", "effectiveFrom");
CREATE INDEX "PricingCatalogVersion_currencyCode_idx" ON "PricingCatalogVersion"("currencyCode");

CREATE UNIQUE INDEX "PricingItem_versionId_refCode_key" ON "PricingItem"("versionId", "refCode");
CREATE INDEX "PricingItem_versionId_kind_idx" ON "PricingItem"("versionId", "kind");

CREATE UNIQUE INDEX "PricingDiscount_versionId_code_key" ON "PricingDiscount"("versionId", "code");
CREATE UNIQUE INDEX "PricingTax_versionId_code_key" ON "PricingTax"("versionId", "code");

CREATE INDEX "PricingEstimate_createdAt_idx" ON "PricingEstimate"("createdAt");
CREATE INDEX "PricingEstimate_source_createdAt_idx" ON "PricingEstimate"("source", "createdAt");
CREATE INDEX "PricingEstimate_tenantId_idx" ON "PricingEstimate"("tenantId");
-- Serves the public idempotency lookup: "is this fingerprint already stored, and
-- when was it stored?"
CREATE INDEX "PricingEstimate_requestFingerprint_createdAt_idx" ON "PricingEstimate"("requestFingerprint", "createdAt");
CREATE INDEX "PricingEstimate_catalogCode_catalogVersion_idx" ON "PricingEstimate"("catalogCode", "catalogVersion");

-- AddForeignKey
ALTER TABLE "PricingCatalog" ADD CONSTRAINT "PricingCatalog_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PricingCatalogVersion" ADD CONSTRAINT "PricingCatalogVersion_catalogId_fkey" FOREIGN KEY ("catalogId") REFERENCES "PricingCatalog"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- RESTRICT, not CASCADE: a currency a published price list is denominated in must
-- not be deletable out from under it.
ALTER TABLE "PricingCatalogVersion" ADD CONSTRAINT "PricingCatalogVersion_currencyCode_fkey" FOREIGN KEY ("currencyCode") REFERENCES "PricingCurrency"("code") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PricingItem" ADD CONSTRAINT "PricingItem_versionId_fkey" FOREIGN KEY ("versionId") REFERENCES "PricingCatalogVersion"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PricingDiscount" ADD CONSTRAINT "PricingDiscount_versionId_fkey" FOREIGN KEY ("versionId") REFERENCES "PricingCatalogVersion"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PricingTax" ADD CONSTRAINT "PricingTax_versionId_fkey" FOREIGN KEY ("versionId") REFERENCES "PricingCatalogVersion"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- RESTRICT, and this is the point of the constraint: a version that priced a
-- commercial record cannot be deleted, so history cannot be pruned by deleting
-- the price list it came from.
ALTER TABLE "PricingEstimate" ADD CONSTRAINT "PricingEstimate_catalogVersionId_fkey" FOREIGN KEY ("catalogVersionId") REFERENCES "PricingCatalogVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Append-only enforcement, in the database rather than in a service that could be
-- bypassed. A price list is edited; an estimate a customer has seen is not.
CREATE FUNCTION "PricingEstimate_reject_mutation"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'core_db."PricingEstimate" is append-only (PHASE 8.2): % was refused', TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$;

CREATE TRIGGER "PricingEstimate_append_only"
  BEFORE UPDATE OR DELETE ON "PricingEstimate"
  FOR EACH ROW EXECUTE FUNCTION "PricingEstimate_reject_mutation"();

-- Which currencies this deployment COULD quote in, and at what scale.
--
-- The scales are ISO-4217 exponents: facts about the currencies, not prices, and
-- not this business's decisions. `enabled` is FALSE for every one of them on
-- purpose — which currencies Aria invoices in is a commercial decision that has
-- not been made (§19), and this migration must not make it by omission. Until an
-- operator enables one, every estimate is refused with PRICING_CURRENCY_DISABLED
-- even if PUBLIC_PRICING_ENABLED is set.
INSERT INTO "PricingCurrency" ("code", "scale", "displayName", "enabled", "createdAt", "updatedAt") VALUES
  ('IRR', 0, 'Iranian rial', false, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('IRT', 0, 'Iranian toman', false, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('USD', 2, 'US dollar', false, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('EUR', 2, 'Euro', false, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('AED', 2, 'UAE dirham', false, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);


