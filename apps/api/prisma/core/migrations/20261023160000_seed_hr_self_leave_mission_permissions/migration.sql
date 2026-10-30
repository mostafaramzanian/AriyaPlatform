-- Self-service leave + mission: register `hr.leave.read.self` and
-- `hr.mission.read.self` in the catalogue and grant them explicitly, in the style of
-- 20261023120000_seed_hr_attendance_self_permission.
--
-- WHAT THEY GATE:
--   `hr.leave.read.self`    -> `GET /hr/leave-requests/me` and
--                              `GET /hr/leave-requests/me/balance` — the personal
--                              leave requests and the caller's own entitlement
--                              position computed from the governing policy limits.
--   `hr.mission.read.self`  -> `GET /hr/missions/me` — the caller's own mission
--                              requests.
-- In every case the subject is never client-supplied: the service resolves the
-- authenticated account's OWN employee records from `actor.tenantId` +
-- `actor.userId` (Employee.userId is optional and non-unique BY DESIGN, so the
-- resolution is a `findMany`, not an arbitrary `findFirst`).
--
-- WHY NEW PERMISSIONS AND NOT `hr.leave.read` / `hr.mission.read`: those are the
-- TENANT-WIDE remits. Reusing them for self-service would hand every staff account
-- the whole register — the exact overgrant this entitlement exists to prevent.
--
-- GRANTS:
--   SUPER_ADMIN      -> granted. Holds the full catalogue by definition; matches
--                       RolePermissions[SUPER_ADMIN] in roles.ts.
--   ADMIN            -> granted. The tenant's HR administrator may also be staff.
--   EMPLOYEE         -> granted. THE POINT OF THE STRINGS: the staff role reads its
--                       own leave and mission requests and nothing else. EMPLOYEE
--                       still holds NEITHER `hr.leave.read`/`manage`/`approve`/`policy`
--                       NOR `hr.mission.read`/`manage`/`approve`/`policy`.
--   every other role -> NONE.
--
-- Idempotent (ON CONFLICT DO NOTHING) so core_db can be rebuilt from migrations
-- alone and a re-run is a no-op.
INSERT INTO "Permission" (id, name, "displayName", domain, description)
VALUES
  ('hr-leave-read-self', 'hr.leave.read.self', 'Read Own Leave Requests', 'HR',
   'Read the leave requests and entitlement position of the employee records linked to the caller''s own account'),
  ('hr-mission-read-self', 'hr.mission.read.self', 'Read Own Mission Requests', 'HR',
   'Read the mission requests of the employee records linked to the caller''s own account')
ON CONFLICT (name) DO NOTHING;

INSERT INTO "RolePermission" (id, "roleId", "permissionId")
SELECT gen_random_uuid()::text, r.id, p.id
FROM "Role" r
CROSS JOIN "Permission" p
WHERE r.name IN ('SUPER_ADMIN', 'ADMIN', 'EMPLOYEE')
  AND p.name IN ('hr.leave.read.self', 'hr.mission.read.self')
ON CONFLICT ("roleId", "permissionId") DO NOTHING;
