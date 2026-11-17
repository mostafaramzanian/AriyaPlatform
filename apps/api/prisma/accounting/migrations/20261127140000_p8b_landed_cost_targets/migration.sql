-- PHASE 8B (AC-COST-01) follow-through — durable receipt targets on the landed
-- cost document. Additive column only; no row write, no alteration of
-- existing objects' semantics.

ALTER TABLE "accounting_landed_cost_document"
  ADD COLUMN "receiptTargets" JSONB;
