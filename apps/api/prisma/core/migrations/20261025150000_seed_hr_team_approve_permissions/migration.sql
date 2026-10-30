-- Direct-manager approval workflow: register `hr.leave.read.team` and
-- `hr.mission.read.team`, and extend the grants so a LINE MANAGER can actually
-- perform the role the flow routes to them.
--
-- WHAT THEY GATE:
--   `hr.leave.read.team`    -> `GET /hr/leave-requests/team` — the DIRECT REPORTS'
--                              leave requests, scoped server-side through the
--                              ACTIVE employment edges (the caller's own linked
--                              employee records as manager; their reports' rows
--                              as the page).
--   `hr.mission.read.team`  -> `GET /hr/missions/team` — the same scope for
--                              mission requests.
--   `hr.leave.approve` / `hr.mission.approve` (ALREADY REGISTERED) now gate the
--                              pending queues and the decision routes that the
--                              DIRECT_MANAGER flow routes to an ordinary manager.
--
-- WHY EMPLOYEE RECEIVES ALL FOUR:
--   * the read.team strings are self-limiting — a non-manager's manager-edge
--     lookup resolves to an EMPTY set, so granting them to every staff account
--     widens nothing; and
--   * the approve strings are CAPABILITY, not decision authority — the service
--     still requires the actor to BE the resolved approver of the ACTIVE step
--     (§25.2). Without them, an ordinary line manager could never decide the
--     request routed to them: the role check would refuse before the flow check
--     was reached.
--
-- GRANTS (matching RolePermissions in src/auth/rbac/constants/roles.ts):
--   SUPER_ADMIN / ADMIN / EMPLOYEE -> all four strings.
--   every other role               -> NONE.
-- Idempotent (ON CONFLICT DO NOTHING) so core_db can be rebuilt from migrations
-- alone and a re-run is a no-op.
INSERT INTO "Permission" (id, name, "displayName", domain, description)
VALUES
  ('hr-leave-read-team', 'hr.leave.read.team', 'Read Team Leave Requests', 'HR',
   'Read the leave requests of the caller''s direct reports (resolved through active employment records)'),
  ('hr-mission-read-team', 'hr.mission.read.team', 'Read Team Mission Requests', 'HR',
   'Read the mission requests of the caller''s direct reports (resolved through active employment records)')
ON CONFLICT (name) DO NOTHING;

INSERT INTO "RolePermission" (id, "roleId", "permissionId")
SELECT gen_random_uuid()::text, r.id, p.id
FROM "Role" r
CROSS JOIN "Permission" p
WHERE r.name IN ('SUPER_ADMIN', 'ADMIN', 'EMPLOYEE')
  AND p.name IN (
    'hr.leave.read.team',
    'hr.mission.read.team',
    'hr.leave.approve',
    'hr.mission.approve'
  )
ON CONFLICT ("roleId", "permissionId") DO NOTHING;
