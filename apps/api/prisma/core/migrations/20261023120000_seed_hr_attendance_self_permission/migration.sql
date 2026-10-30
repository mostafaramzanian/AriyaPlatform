-- Self-service attendance: register `hr.attendance.read.self` in the catalogue and
-- grant it explicitly, in the style of 20260918130000_seed_hr_attendance_permission_grants.
--
-- WHAT IT GATES: `GET /hr/attendance/me` — the personal attendance page. The subject
-- is never client-supplied: the service resolves the authenticated account's OWN
-- employee records from `actor.tenantId` + `actor.userId` (Employee.userId is
-- optional and non-unique BY DESIGN, so the resolution is a `findMany`, not an
-- arbitrary `findFirst`), and constrains every attendance read to those ids.
--
-- WHY A NEW PERMISSION AND NOT `hr.attendance.read`: the register read is the
-- TENANT-WIDE remit. Reusing it for self-service would hand every staff account the
-- whole register — the exact overgrant this entitlement exists to prevent.
--
-- GRANTS:
--   SUPER_ADMIN      -> granted. Holds the full catalogue by definition; the CROSS
--                       JOIN matches RolePermissions[SUPER_ADMIN] in
--                       src/auth/rbac/constants/roles.ts.
--   ADMIN            -> granted. The tenant's HR administrator may also be staff; the
--                       grant adds nothing the register pair does not already cover.
--   EMPLOYEE         -> granted. THE POINT OF THE STRING: the staff role reads its
--                       own attendance and nothing else. EMPLOYEE still holds NEITHER
--                       `hr.attendance.read` NOR `hr.attendance.manage`.
--   every other role -> NONE. OPERATIONS_ADMIN / SECURITY_ADMIN / PARTNER / CUSTOMER /
--                       VISITOR gain nothing.
--
-- Idempotent (ON CONFLICT DO NOTHING) so core_db can be rebuilt from migrations
-- alone and a re-run is a no-op. The 'HR' PermissionDomain member already exists
-- (added by 20260916100000), so no ALTER is needed — and none may be: PostgreSQL
-- forbids USING a freshly added enum value inside the transaction that added it.
INSERT INTO "Permission" (id, name, "displayName", domain, description)
VALUES
  ('hr-attendance-read-self', 'hr.attendance.read.self', 'Read Own Attendance', 'HR',
   'Read the attendance rows of the employee records linked to the caller''s own account')
ON CONFLICT (name) DO NOTHING;

INSERT INTO "RolePermission" (id, "roleId", "permissionId")
SELECT gen_random_uuid()::text, r.id, p.id
FROM "Role" r
CROSS JOIN "Permission" p
WHERE r.name IN ('SUPER_ADMIN', 'ADMIN', 'EMPLOYEE')
  AND p.name = 'hr.attendance.read.self'
ON CONFLICT ("roleId", "permissionId") DO NOTHING;
