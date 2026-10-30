-- Per-user attendance visibility policy — see schema.prisma for the contract.
-- Scope names a RULE, never a member list: the employee set is computed at read
-- time from current employment facts (manager links, unit assignment), so a
-- transfer changes effective visibility with no rewrite of this row.
CREATE TYPE "AttendanceVisibilityScope" AS ENUM ('SELF', 'DIRECT_REPORTS', 'REPORTING_TREE', 'ORGANIZATION_UNIT', 'TENANT');

CREATE TABLE "AttendanceVisibilityPolicy" (
  id uuid NOT NULL,
  tenant_id text NOT NULL,
  user_id text NOT NULL,
  scope "AttendanceVisibilityScope" NOT NULL,
  organization_unit_id uuid,
  include_descendants boolean NOT NULL DEFAULT false,
  can_export boolean NOT NULL DEFAULT false,
  updated_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL,
  CONSTRAINT "AttendanceVisibilityPolicy_pkey" PRIMARY KEY (id),
  CONSTRAINT "AttendanceVisibilityPolicy_tenantId_userId_key" UNIQUE (tenant_id, user_id),
  -- A unit id is REQUIRED for ORGANIZATION_UNIT and meaningless elsewhere:
  -- storing one on another scope would be a second answer to "what governs".
  CONSTRAINT "AttendanceVisibilityPolicy_scope_unit_check" CHECK (
    (scope = 'ORGANIZATION_UNIT') = (organization_unit_id IS NOT NULL)
  ),
  CONSTRAINT "AttendanceVisibilityPolicy_unit_fkey" FOREIGN KEY (organization_unit_id)
    REFERENCES "OrganizationUnit"(id) ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX "AttendanceVisibilityPolicy_tenantId_idx" ON "AttendanceVisibilityPolicy"(tenant_id);
