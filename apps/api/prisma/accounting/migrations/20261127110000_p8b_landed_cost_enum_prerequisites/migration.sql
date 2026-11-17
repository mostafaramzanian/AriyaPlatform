-- ============================================================================
-- PHASE 8B (AC-COST-01) PREREQUISITE - THE THREE ENUM TYPES `p8b_landed_cost` USES.
--
-- WHY THIS MIGRATION EXISTS (WP-15, F15-02). `20261127120000_p8b_landed_cost` types columns
-- with "LandedCostMethod" (category line 14, line line 89), "LandedCostTaxTreatment"
-- (category line 16) and "LandedCostDocumentStatus" (document line 58) - and created only
-- "LandedCostPolicyStatus". No migration anywhere in this history created the other three, so
-- `prisma migrate deploy` against an EMPTY database failed at the first CREATE TABLE with
--
--     ERROR: type "LandedCostMethod" does not exist   (SQLSTATE 42704)
--
-- reproduced on 2026-11-17 on a disposable PostgreSQL 16.15 cluster (system identifier
-- 7709021467399995430, port 55439) after fourteen migrations had applied cleanly. A LATER
-- migration cannot repair that: the reference is INSIDE `p8b`, earlier in the chain. This
-- file is therefore authored to sort IMMEDIATELY BEFORE it (20261127110000 < 20261127120000).
--
-- WHY A PRE-STEP AND NOT AN EDIT OF `p8b`. An applied migration is immutable: editing it
-- changes its checksum and fails every database that already recorded it. This history may
-- already contain `p8b` - it applies wherever the three types were created out of band - so
-- the repair must be ADDITIVE and MUST be a no-op there.
--
-- WHY THE DO BLOCK. `CREATE TYPE` has no `IF NOT EXISTS`, so the idempotent form is a
-- catalogue probe against `pg_type` in the migration's own search path: on a fresh database
-- the three types are created, and on a database that already has them this file writes
-- nothing while still recording its own migration row. The values are EXACTLY the Prisma
-- enums in `prisma/accounting/schema.prisma`; `accounting-migration-authoring.spec.ts`
-- re-reads BOTH sides and fails if they ever disagree.
--
-- ADDITIVE ONLY: no table, no column, no row, no index, no constraint, no ALTER, and no
-- statement touching an object another migration created. No transaction control of its own.
-- ============================================================================

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
          FROM pg_type t
          JOIN pg_namespace n ON n.oid = t.typnamespace
         WHERE t.typname = 'LandedCostMethod'
           AND n.nspname = ANY (current_schemas(false))
    ) THEN
        CREATE TYPE "LandedCostMethod" AS ENUM ('QUANTITY', 'WEIGHT', 'VOLUME', 'PURCHASE_VALUE', 'DIRECT_ALLOCATION');
    END IF;

    IF NOT EXISTS (
        SELECT 1
          FROM pg_type t
          JOIN pg_namespace n ON n.oid = t.typnamespace
         WHERE t.typname = 'LandedCostTaxTreatment'
           AND n.nspname = ANY (current_schemas(false))
    ) THEN
        CREATE TYPE "LandedCostTaxTreatment" AS ENUM ('NONE', 'RECOVERABLE', 'NON_RECOVERABLE');
    END IF;

    IF NOT EXISTS (
        SELECT 1
          FROM pg_type t
          JOIN pg_namespace n ON n.oid = t.typnamespace
         WHERE t.typname = 'LandedCostDocumentStatus'
           AND n.nspname = ANY (current_schemas(false))
    ) THEN
        CREATE TYPE "LandedCostDocumentStatus" AS ENUM ('DRAFT', 'SUBMITTED', 'VALIDATED', 'APPROVED', 'POSTED', 'CANCELLED');
    END IF;
END
$$;