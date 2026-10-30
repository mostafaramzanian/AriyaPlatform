-- Attendance visibility-scope administration: register `hr.attendance.scope.manage`.
--
-- WHAT IT GATES: the Settings surface that reads and writes per-user
-- AttendanceVisibilityPolicy rows (`/hr/attendance-visibility-policies`). It is
-- authority over WHO may see whose attendance — not a register read or write.
--
-- GRANTS: SUPER_ADMIN + ADMIN only. EMPLOYEE and every other role get NOTHING.
-- Idempotent (ON CONFLICT DO NOTHING).
INSERT INTO "Permission" (id, name, "displayName", domain, description)
VALUES
  ('hr-attendance-scope-manage', 'hr.attendance.scope.manage', 'Manage Attendance Visibility Scopes', 'HR',
   'Configure per-user attendance visibility policies (self / direct reports / reporting tree / organization unit / tenant)')
ON CONFLICT (name) DO NOTHING;

INSERT INTO "RolePermission" (id, "roleId", "permissionId")
SELECT gen_random_uuid()::text, r.id, p.id
FROM "Role" r
CROSS JOIN "Permission" p
WHERE r.name IN ('SUPER_ADMIN', 'ADMIN')
  AND p.name = 'hr.attendance.scope.manage'
ON CONFLICT ("roleId", "permissionId") DO NOTHING;
