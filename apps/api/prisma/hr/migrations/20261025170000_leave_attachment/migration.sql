CREATE TABLE "LeaveAttachment" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" TEXT NOT NULL,
  "leave_request_id" UUID NOT NULL,
  "file_name" VARCHAR(300) NOT NULL,
  "mime_type" VARCHAR(120) NOT NULL,
  "size_bytes" INTEGER NOT NULL,
  "content" BYTEA NOT NULL,
  "uploaded_by" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "LeaveAttachment_pkey" PRIMARY KEY ("id")
);

-- PHASE 8.5.1 (HS-1) -- THE STATEMENT THAT USED TO STAND HERE IS REMOVED, BECAUSE IT COULD NEVER
-- HAVE SUCCEEDED.
--
-- It was: ALTER TABLE "LeaveRequest" ADD CONSTRAINT "LeaveRequest_tenantId_id_key"
--           UNIQUE ("tenant_id","id");
--
-- 20260919120000_hr_leave had already created that exact name as a UNIQUE INDEX on those exact two
-- columns (hr_leave/migration.sql:183), and ADD CONSTRAINT builds an index under the constraint's
-- own name. PostgreSQL therefore answered 42P07 "relation LeaveRequest_tenantId_id_key already
-- exists", this whole migration rolled back, and the sticky P3009 that followed stopped the hr
-- chain -- and every owner after hr in `npm run db:migrate`. It had never applied in ANY
-- environment (staging: finished_at NULL, applied_steps_count 0; production: absent).
--
-- WHY REMOVING IT LOSES NOTHING (measured in Phase 8.5.1, not assumed):
--   * The uniqueness it was re-declaring is already in force, and the two objects are equivalent
--     attribute for attribute: same columns in the same order, default opclasses and collations,
--     indisunique/indisvalid/indisready true, no INCLUDE columns, no predicate, no expressions,
--     NULLS DISTINCT either way. Both forms were built side by side in a throwaway schema and each
--     rejected the same duplicate with 23505; each accepted the same-tenant/different-id and
--     same-id/different-tenant rows.
--   * Nothing needs the CONSTRAINT-ness. No migration in this repository declares DEFERRABLE or
--     NULLS NOT DISTINCT, and hr_db contains zero deferrable constraints.
--   * Duplicate protection on (tenant_id, id) does not come from this object in the first place:
--     "LeaveRequest_pkey" is PRIMARY KEY (id), so id alone is already unique.
--   * Its real job is being the composite-key TARGET, and PostgreSQL accepts a unique INDEX as an
--     FK target: the foreign key declared at the bottom of this file REFERENCES "LeaveRequest"
--     ("tenant_id","id") and depends on this index.
--
-- The index is KEPT. It is not dropped, not renamed, and not re-created here. Do not re-add the
-- ADD CONSTRAINT: it is the name collision, not the uniqueness, that this migration must avoid.
-- Evidence: docs/reports/PHASE-8.5.1-CRITICAL-DEPLOYMENT-BLOCKER-REMEDIATION.md (HS-1).
CREATE INDEX "LeaveAttachment_tenant_request_idx" ON "LeaveAttachment"("tenant_id","leave_request_id");
ALTER TABLE "LeaveAttachment" ADD CONSTRAINT "LeaveAttachment_tenantId_leaveRequestId_fkey" FOREIGN KEY ("tenant_id","leave_request_id") REFERENCES "LeaveRequest"("tenant_id","id") ON DELETE CASCADE;
