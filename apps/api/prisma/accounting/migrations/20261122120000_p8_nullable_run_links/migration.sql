-- PHASE 8 follow-up (FL-034): layers, consumptions and GRNI accruals are
-- created by immediate movement posting, BEFORE any valuation run captures
-- them. Their run links are therefore nullable provenance, not mandatory
-- relations.
ALTER TABLE "accounting_inventory_cost_layer" ALTER COLUMN "runId" DROP NOT NULL;
ALTER TABLE "accounting_inventory_cost_consumption" ALTER COLUMN "runId" DROP NOT NULL;
ALTER TABLE "accounting_grni_accrual" ALTER COLUMN "accrualRunId" DROP NOT NULL;
