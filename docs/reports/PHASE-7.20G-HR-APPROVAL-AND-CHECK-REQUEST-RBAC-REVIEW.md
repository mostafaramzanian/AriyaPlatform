# PHASE 7.20G — HR APPROVAL CONTRACT REVIEW AND CHECK-REQUEST RBAC DIAGNOSIS

Repository: `E:\Ariya-Dev` · Branch: `ui-redesign` · HEAD: `6ebdb4c` (working tree preserved as found)
Window: 2026-10-28, 12:58Z → 13:20Z (Development only)
Mode: **read-only diagnosis.** No API source edit, no schema change, no generated-client sync, no database
mutation, no PM2 mutation, no PM2 restart, no seed, no migration, no git stage/commit/push/stash/reset/checkout.
The only file this phase wrote under `E:\Ariya-Dev` is this report (plus the untracked probe scripts listed in §6).

| Issue | Question this phase answers | Verdict |
| --- | --- | --- |
| HR leave approval (`F-720F-1`) | Is `reason` contractually optional on `POST /hr/leave-requests/:id/approve`, and what is the minimal correct fix? | **`reason` IS optional — the DTO is wrong; one `@IsOptional()` is the correct, non-loosening fix** |
| Financial check-request RBAC | Is the refusal a **slug-versus-ID comparison** defect or a **genuinely missing assignment**? | **Genuinely missing assignment for role `ADMIN` (data state). No slug/ID comparison exists on the authorization read path** |

Recommendation per issue (§9): HR = **READY FOR G-1 REQUEST**; Check-request = **INVESTIGATE FURTHER**
(one bounded, read-only question remains before a repair request is safe to raise).

---

## §1 What was read, and what was deliberately not touched

| Input | Use |
| --- | --- |
| `docs/reports/PHASE-7.20F-CHECK-REQUEST-HR-LEAVE-UNBLOCK-AND-E2E.md` | the live run, `F-720F-1`, the boundary verdict, the identity proof |
| `docs/evidence/phase-7.20f/check-request-boundary.json` | the two refused provisioning attempts, verbatim bodies |
| `docs/evidence/phase-7.20f/hr-leave.json` | the 422 the queue's own approve button produced, with the click coordinates |
| `apps/api/src/modules/hr/dto/leave-approval.dto.ts`, `…/dto/mission-approval.dto.ts`, `…/dto/mission-approval.dto.spec.ts`, `…/dto/employee.dto.ts`, `…/dto/leave-policy.dto.ts`, `…/dto/attendance.dto.ts` | the approval contract, the sibling precedent, the in-module conventions |
| `apps/api/src/modules/hr/leave/leave-requests.controller.ts`, `leave-approval.service.ts` | the route/decorator/service contract |
| `apps/web/src/components/hr/HrLeaveApprovalView.tsx`, `apps/web/src/lib/hr-leave-approval-api.ts` | the queue's real payload |
| `apps/api/src/main.ts` | the global `ValidationPipe` posture that turns a validator failure into 422 |
| `apps/api/src/auth/rbac/**` (controller, DTOs, guard, permission service, hierarchy validation, constants) | the whole authorization path |
| `apps/api/prisma/core/migrations/20261003160100_*`, `20261004160000_*` | the two seed-grant migrations that were supposed to give `ADMIN` the seven remits |
| `apps/api/prisma/seed.ts`, `apps/api/prisma/seed-migration-replay.ts` | the documented ordering defect and the repository's own repair + self-certification path |
| `apps/api/test/fixtures/financial-check-provisioning.ts`, `apps/api/src/modules/financial/check-request/check-request.controller.spec.ts` | the in-repo provisioning shape and the route metadata tests |
| live `core_db` **read-only** (5 probes, §2) | the tenant's own stored RBAC facts and the migration ledger |

Not touched: `E:\ERP`, Production, `publish-work`, backups, historical `AuditLog`/outbox rows, `KEEP`-marked
comments, retained test users/fixtures. No side-effecting E2E operation was repeated to obtain cleaner logs.

---

## §2 Method — the five instruments, and the one measurement defect they corrected

Every database statement this phase issued is a `SELECT`, and each probe opened its session with
`BEGIN READ ONLY`, so PostgreSQL itself (SQLSTATE 25006) refuses any write on those connections — the
read-only guarantee is the server's, not the script's good intentions. No credential is printed by any probe
(the connection string is read from `apps/api/.env` into memory only).

| Probe (untracked, in the repo root) | Question |
| --- | --- |
| `.tmp-720g-rbac-probe.cjs` | the tenant's roles, grants, catalogue ids, migration ledger, entitlement rows |
| `.tmp-720g-checksum-audit.cjs` | **did any migration file change after it was applied?** (re-computes Prisma's recorded `sha256`) |
| `.tmp-720g-grant-provenance.cjs` | when each grant row appeared, and whether the migrations' own `ADMIN` enumeration matches today |
| `.tmp-720g-audit-trail.cjs` | has any in-app grant *replacement* ever happened? (`rbac_role_permissions_updated`) |
| `.tmp-720g-timeline-utc.cjs` | the same timeline, **formatted in SQL in UTC** |

**The measurement defect this phase found in its own first pass, disclosed because it changes every number:**
`Permission/Role/RolePermission/AuditLog.createdAt` are `timestamp WITHOUT time zone` holding UTC wall-clock
(the writing session's `TimeZone` is `Etc/UTC`), while `_prisma_migrations.started_at/finished_at` are
`timestamp WITH time zone`. A Node process running with `TZ=+03:30` (this host) parses the naive columns as
*local* time, so printing the two side by side silently shifted every grant by **3 h 30 m**. The first pass
therefore placed the financial grant rows *before* the earliest ledger entry and suggested a history defect
that does not exist. Every timestamp cited below is `to_char(… , 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')` computed in
SQL; the corrected timeline makes grants, catalogue rows, the migration ledger and the audit window agree to
the millisecond (§4.6).

---

## §3 Issue 1 — the HR leave approval contract

### 3.1 The defect as recorded, and reproduced by reading

`docs/evidence/phase-7.20f/hr-leave.json` (`uiDecisionAttempt`, and `productFinding.id = F-720F-1`) records a
real click on the manager queue's own approve button —
`data-testid="hr-leave-approval-approve-ae8d9f5e-af28-4aab-95b7-0acdac0f0e67"` — answered with:

```
POST /api/v1/hr/leave-requests/c79b9892-9f20-45c9-ad2b-7714a3333e13/approve   422
{"code":"VALIDATION_FAILED","message":"Validation failed","details":[{"property":"reason",
 "constraints":{"maxLength":"reason must be shorter than or equal to 500 characters",
                "minLength":"reason must be longer than or equal to 1 characters",
                "isString":"reason must be a string"},"children":[]}]}
```

Three constraints failing **at once** on a field the caller never sent is the signature of one specific
mechanism, and it is confirmed in source rather than inferred:

* `apps/web/src/components/hr/HrLeaveApprovalView.tsx:106-118` — `decide('approve')` calls
  `approveLeaveRequest(leaveRequestId, {})`: **an empty object, no `reason` key at all**, by design ("an
  approval need not say why … `reason` is optional and stays absent", same file, lines 87-88).
* `apps/web/src/lib/hr-leave-approval-api.ts:155-215` — `ApproveLeaveRequestInput.reason?: string` is
  documented as "Omitted when `undefined` — never sent as `null`", and `approveLeaveRequest` sends *at most*
  `reason`. The 7.20F artifact's `apps/web/…/HrLeaveApprovalView.tsx:210-217` citation is the same call site.
* `apps/api/src/modules/hr/dto/leave-approval.dto.ts:80-86` — the DTO the route binds:

  ```ts
  export class ApproveLeaveRequestDto {
    @TrimmedReason() @IsString() @MinLength(1) @MaxLength(MAX_LEAVE_DECISION_REASON_LENGTH)
    reason?: string;      // ← `?` is a TYPE-level optional; class-validator never sees it
  }
  ```

* `apps/api/src/main.ts:27-40` — the global `ValidationPipe({ whitelist: true, forbidNonWhitelisted: true,
  transform: true, exceptionFactory: … })` turns any validator failure into `422 VALIDATION_FAILED`, which is
  exactly the envelope recorded above.

So the failing comparison is **not** a policy, a guard, or a service rule. It is `class-validator` running
`@IsString()` / `@MinLength(1)` / `@MaxLength(500)` against `undefined`, because `reason?: string` says nothing
to the validator and the class carries **no `@IsOptional()`**.

### 3.2 Is `reason` contractually optional? — four independent statements, all saying yes

| # | Source | What it says |
| --- | --- | --- |
| 1 | `apps/api/src/modules/hr/dto/leave-approval.dto.ts:42-51`, `:67-79` | "`RejectLeaveRequestDto.reason` is REQUIRED; `ApproveLeaveRequestDto.reason` is OPTIONAL. … AN APPROVAL NEED NOT SAY WHY (§21). Requiring a reason here would invent a rule nobody agreed: an approver who simply agrees has nothing to add" |
| 2 | `apps/api/src/modules/hr/leave/leave-approval.service.ts:470-472`, `:642-670` | `approve(actor, id, reason?: string)`; `normalizeReason()` maps a missing reason to `null` for an APPROVE (the column is nullable) and refuses a blank one **only** for `REJECT` |
| 3 | `apps/web/src/lib/hr-leave-approval-api.ts:155-161` | "Optional note recorded on the step. Omitted when `undefined` — never sent as `null`" |
| 4 | `apps/api/src/modules/hr/dto/mission-approval.dto.ts:11-33` (the module's OWN precedent) | the identical defect, already diagnosed and fixed for Mission: "Without `@IsOptional()` the global `ValidationPipe` … answered `422 VALIDATION_FAILED … reason must be a string` — so `MissionApprovalPanel`'s own approve button, which sends `{}` …, could never complete." The fix is `@IsOptional()` **on APPROVE ONLY**, with `@MinLength(1)` retained on rejection |

**Answer: `reason` is contractually optional, and the UI is not the party in the wrong.** The type-level
optional was never given to the validator, and the Mission surface already carries the reviewed correction for
exactly this shape. Requiring the reason instead — making the queue block approval until a note is typed —
would contradict §21 and refuse an act the domain says is legal: a regression dressed as a fix.

### 3.3 The minimal correct fix

One decorator, mirroring the sibling class that already solves this:

```ts
// apps/api/src/modules/hr/dto/leave-approval.dto.ts
export class ApproveLeaveRequestDto {
  @IsOptional()                                 // ← the fix
  @TrimmedReason() @IsString() @MinLength(1) @MaxLength(MAX_LEAVE_DECISION_REASON_LENGTH)
  reason?: string;
}
```

It is **not a loosening**, and that is checkable rather than asserted:

| Payload | After the fix | Why |
| --- | --- | --- |
| `{}` (the queue's real payload) | accepted, `reason === undefined` | the whole defect |
| `'a'` … 500 chars | accepted | valid statement of a reason |
| `'   '` | **still refused** | `@TrimmedReason()` trims first, so `@MinLength(1)` sees `''` |
| 501 chars | **still refused** | `@MaxLength(500)` |
| `42`, `true`, `[]`, `{}` | **still refused** | `@IsString()` |
| `{ reason: 'ok', actorId/stepId/status/decision }` | **still refused** | whitelist + `forbidNonWhitelisted` |
| `RejectLeaveRequestDto` with `{}`, `''`, `'   '` | **unchanged, still 422** | the mandatory path was not touched |

Three in-module precedents put this shape on established ground, so no new convention is invented:

* `apps/api/src/modules/hr/dto/mission-approval.dto.ts:27-33` — optional approval reason, fixed exactly this way;
* `apps/api/src/modules/hr/dto/employee.dto.ts:205-215` — `@IsOptional()` **with** `@MinLength(1)` retained: this
  module's existing spelling of "may be absent, but if you state it, it must say something";
* `apps/api/src/modules/hr/dto/leave-policy.dto.ts:208-217` — `@IsOptional() @TrimmedReason()` on
  `ArchiveLeavePolicyVersionDto.reason`, the same "optional, trimmed" family.

### 3.4 One contract question the change must settle explicitly (not silently)

The sibling Mission DTO omits `@MinLength`, so Mission accepts `{reason: ''}` and treats it as no reason; Leave
keeps `@MinLength(1)`, so `{reason: ''}` stays a 422 there. Both readings are defensible — `normalizeReason`
would treat `''` as no reason, while the stricter shape matches `employee.dto.ts`.
**Recommendation: keep `@MinLength(1)` (the stricter, already-established shape) and pin the behaviour in the
test matrix**, so the choice is a recorded decision rather than an accident of which sibling was copied. A
reviewer who prefers the Mission reading must make it a *second, deliberate* edit with its own test — never a
side effect of adding `@IsOptional()`.

### 3.5 Tests this change must carry (files, not intentions)

| # | Test | Where | What it pins |
| --- | --- | --- | --- |
| T1 | **The queue's actual payload is a complete request**: `plainToInstance(ApproveLeaveRequestDto, {})` + `validate(…, { whitelist: true, forbidNonWhitelisted: true })` → `failed === []`, `instance.reason` undefined | new `apps/api/src/modules/hr/dto/leave-approval.dto.spec.ts`, mirroring the existing `mission-approval.dto.spec.ts:36-50` (no HTTP, no DB) | the defect itself; this is the assertion that fails today |
| T2 | `null` accepted (the value `normalizeReason` reads as "no reason"); a stated reason is trimmed; exactly 500 accepted, 501 refused; non-strings refused; undeclared fields refused | same spec | optional ≠ open object |
| T3 | The mandatory path was **not** loosened: `RejectLeaveRequestDto` refuses `{}`, `''`, `'   '`, 501 chars and non-strings, and accepts a valid reason | same spec, second `describe` (mirroring `mission-approval.dto.spec.ts:84-99`) | the fix reached one class, not the contract |
| T4 | Service-level: `normalizeReason` yields `null` for an approval with no reason, and refuses a blank reason for a rejection | extend `apps/api/src/modules/hr/leave/leave-approval.service.spec.ts` | the nullable column is reached with `null`, never `''` |
| T5 | **Regression on the manager queue's own payload**: `POST /hr/leave-requests/:id/approve` with `{}` → 200, step `APPROVED`, request `APPROVED`, audit act `approve` | extend `apps/api/test/hr-runtime.e2e-spec.ts` | the end-to-end operation the button performs |
| T6 | **Correct the stale expectation in `apps/api/test/hr.e2e-spec.ts:3453-3570`** | same file | see below |

T6 is **test drift, not a product defect**, and it is part of why this reached production behaviour unnoticed.
That section asserts the approve route is `404`, that `hr.leave.approve` is absent from the catalogue, and that
exactly two `hr.leave.*` permissions exist. All three are false today: the route is
`apps/api/src/modules/hr/leave/leave-requests.controller.ts:310-320`; the permission row exists (catalogue row
present since 2026-10-14T06:01:24Z, §4.6); and the `hr.leave.*` family is larger than two. The block encodes the
pre-Phase-54-E world and was never revisited when the decision routes landed. It must be corrected in the same
change, with the measured truth — not deleted to make a suite green. **This phase did not run that suite** (an
e2e run writes to databases); the claim is a source reading and is disclosed as one.

### 3.6 Live acceptance criteria (for the implementing phase)

1. In the manager queue (`hr.leave.approve`), press «تأیید» **without typing a note** → the row leaves the queue,
   no `422`, and a success message renders.
2. The decided step reports status `APPROVED` and `decisionReason: null` — an absent reason stored as `null`,
   never `''`.
3. The requester's live session shows the request `APPROVED` **without a reload**, through
   `request.status_changed` — the delivery path the 7.20F run already proved end to end
   (`runId=P720F-HR-LEAVE-20261028T124806Z`: queue 2→3 rows on `request.created`, no reload, 0 observer writes).
4. Rejection still refuses a blank reason in the UI **and** at the API; the 403 semantics of `hr.leave.approve`
   and the self-approval refusal (403) recorded in 7.20F are unchanged.
5. Falsifiers to watch: any `422 VALIDATION_FAILED` naming `reason` on an approval; a stored `''` in
   `decision_reason`; a queue row that disappears with no decision record.

### 3.7 Blast radius, and the approval this needs

The fix is a **one-line change in `apps/api/src`**, so it triggers the API's own rebuild/reload path — the same
class of side effect the 7.20F run disclosed when it accidentally killed API PID 22128 and restored it with
`pm2 restart ariya-api` (that report's §1; `/health` + `/ready` verified afterwards). It changes **no** guard,
no route, no permission, no schema and no frontend file. → **`READY FOR G-1 REQUEST`.**

---

## §4 Issue 2 — Financial check-request RBAC: the exact failing comparison

### 4.1 The failing operation, and what was recorded

The 7.20F scenario needed a **second authenticatable holder of `financial.check.approve`** so that the submit
fan-out (`apps/api/src/modules/financial/check-request/check-request.service.ts:645-652`, publishing to
`userIdsWithPermission(tenantId, 'financial.check.approve')` **minus the actor**, per `:325-330`) could reach a
live observer. `docs/evidence/phase-7.20f/check-request-boundary.json` records both provisioning routes refused:

| Attempt | Request | Answer | Read-back |
| --- | --- | --- | --- |
| A | `POST /rbac/assign-role` `{ userId: "1d0c0c33-…", roleId: "super-admin-role" }` | **400** `{"message":"SUPER_ADMIN role cannot be assigned"}` | the identity still holds only `OPERATIONS_ADMIN` |
| B | `PUT /rbac/roles/ops-admin-role/permissions` `{ permissionIds: ["financial-check-approve"] }` | **422** `VALIDATION_FAILED` — `permissionIds must be a UUID, each value in permissionIds must be a UUID` | `permissionCount: 0`, `permissions: []` |

`tenantUnchanged: true`; neither attempt wrote anything.

### 4.2 The authorization path, traced — where the comparison actually happens

```
route @Roles(Permissions.FINANCIAL_CHECK_APPROVE)      check-request.controller.ts:203-205 (approve), :215-217 (reject),
                                                        :230-232 (request-correction), :279-281 (executive approval);
                                                        :135/:142/:157 are the three FINANCIAL_CHECK_READ gates
   ↓
RolesGuard.canActivate                                  auth/rbac/guards/roles.guard.ts:61-101
   reads the `roles` metadata (the `@Roles()` key — the Phase-33N fix), then asks the PORT
   ↓
PermissionSource.getEffectivePermissions(sub, claims)    platform/auth/permission-source.contract.ts
   ↓
CorePermissionSource                                     auth/rbac/services/core-permission-source.ts:37-46
   asymmetric trust → the token's `perm` claim, DB never touched
   legacy HMAC trust → PermissionService.getUserPermissions(sub)
   ↓
PermissionService.getUserPermissions                     auth/rbac/services/permission.service.ts:63-107
   userRole.findMany → role.permissions → permission.name      ← (line 93) collects permission NAMES
   cached under `user:permissions:<id>` (15 min)
   ↓
RolesGuard: userPermissions.includes('financial.check.approve')     (string comparison, line 92-94)
```

**The comparison is between permission NAME STRINGS on both sides.** `Permissions.FINANCIAL_CHECK_APPROVE` is
the literal `'financial.check.approve'` (`auth/rbac/constants/permissions.ts:434`), and the catalogue side is
`RolePermission → Permission.name`, also the literal `'financial.check.approve'`. There is **no identifier
lookup anywhere on the read path** — no `permissionId` comparison, no slug↔UUID translation, nothing that could
fail because the stored row's `id` is a hyphenated slug instead of a UUID.

**Therefore the refusal is not a slug-versus-ID comparison defect at the guard.** It is one of two other things,
and the next two sections separate them.

### 4.3 Where the slug-versus-UUID mismatch really is: the product's own write path

| Fact (measured, §4.5) | Consequence |
| --- | --- |
| All **75** `Permission.id` values are hyphenated slugs (`financial-check-approve`), **0** are UUID-shaped — a convention the creating migration states in its own text: "Ids follow the existing hyphenated convention" (`apps/api/prisma/core/migrations/20261003160100_seed_financial_permission_grants/migration.sql:46-65`) | the data is self-consistent |
| `PUT /rbac/roles/:roleId/permissions` is the only route in the API that grants a permission to a role (`auth/rbac/rbac.controller.ts:239-250`), and its body is `UpdateRolePermissionsDto.permissionIds: string[]` validated `@IsUUID('all', { each: true })` (`auth/rbac/dto/rbac.dto.ts:35-39`) | **this is the slug-versus-ID mismatch: the DTO demands UUIDs; the catalogue it manages stores slugs.** Attempt B is refused *before the service is reached* |
| `PermissionService.updateRolePermissions` is a **replace**, not a merge: `deleteMany({ roleId })` then `createMany(permissionIds)` (`permission.service.ts:337-353`) | the route is also the only code in the repo that can *remove* a grant — relevant to §4.5 |
| `AssignRoleDto.roleId` is `@IsString() @IsNotEmpty()` (`rbac.dto.ts:11-18`), so it accepts the slug `super-admin-role` — and then `HierarchyValidationService` refuses the role **by name**: "SUPER_ADMIN cannot be assigned" (`auth/rbac/services/hierarchy-validation.service.ts:48-51`) | Attempt A's 400 is a **policy**, deliberately not a defect: the only role that holds the seven remits is structurally unassignable, and that must not be "fixed" |

So the tenant has three independent locks on the intended flow, and only the **middle** one is a code defect:
(1) the only holder is unassignable by policy; (2) the role-management route cannot express the ids this tenant
stores; (3) `ADMIN` — the role the catalogue *declares* as the tenant's other holder — holds none of the seven
(§4.4-§4.6).

### 4.4 What the tenant's own core_db holds (read-only, measured)

| Measurement | Value |
| --- | --- |
| Catalogue size | **75** permissions |
| The seven `financial.check.*` rows | all present, `idIsUuid: false` for every one (hyphenated slug ids) |
| Holders of each of the seven | **`SUPER_ADMIN` only** |
| `SUPER_ADMIN` grants | **75** — the whole catalogue |
| `ADMIN` grants | **16**: `blog.read/write/publish/delete`, `commerce.supplier.manage`, `hr.attendance.read.self`, `hr.attendance.scope.manage`, `hr.leave.approve`, `hr.leave.read.self`, `hr.leave.read.team`, `hr.mission.approve`, `hr.mission.read.self`, `hr.mission.read.team`, `inventory.read/manage/approve` — **0 of the 7 financial remits** |
| `EMPLOYEE` grants | 7 · `SECURITY_ADMIN` / `OPERATIONS_ADMIN` / `PARTNER` / `CUSTOMER` / `VISITOR`: 0 each |
| `ADMIN`'s declared set in the code-side mirror (`RolePermissions.ADMIN`, `auth/rbac/constants/roles.ts:143-284`) | **68** `Permissions.*` references ⇒ **52 declared-but-unheld** in this tenant |
| Declared holders of the seven (catalogue + both migrations) | `SUPER_ADMIN` **and** `ADMIN` (`roles.ts:247-259`; `20261003160100…:77-85`; `20261004160000…:61-68`) ⇒ the tenant **contradicts its own declaration** |
| The migrations' OWN `ADMIN` enumeration, run read-only today | returns the 3 F1 permission rows ⇒ the predicate is **satisfiable**; the rows are simply **absent** |
| `ModuleRegistrationTenant` / `ModuleFeatureGrant` for `tenant-test-1` | `financial` registered, `financial/check-request` granted ⇒ **the entitlement layer is not the blocker** |

### 4.5 Was the grant ever written and later removed? — three independent tests, all negative

| Test | Instrument | Result | Reading |
| --- | --- | --- | --- |
| Did a migration file change after it was applied? | re-computed `sha256` of all 72 core `migration.sql` files against `_prisma_migrations.checksum` | **70/72 MATCH**; the two that drifted are `20261017140100_seed_commerce_supplier_permission` and `20261026120000_announcement_audience_attachments_reads` — **not** the financial pair | the applied text of `20261003160100` **did contain** the `ADMIN` block (lines 77-85) |
| Does any migration delete or rewrite grants? | every core `migration.sql` searched for `DELETE FROM`, `UPDATE "RolePermission"`, `UPDATE "Permission"` | **zero matches** | no migration removed them |
| Has the only in-app remover ever run? | `AuditLog` for `action = 'rbac_role_permissions_updated'` **or** `resourceId IN ('admin-role','super-admin-role')` — the event `updateRolePermissions` emits (`permission.service.ts:365-371`) | **0 rows**, inside an `AuditLog` window of 1 480 rows spanning `2026-10-14T06:10:56Z` → `2026-10-28T12:51:35Z` | **no grant replacement of `ADMIN` or `SUPER_ADMIN` has ever happened through the application** |

A replacement would in any case be visible in the data: `updateRolePermissions` re-creates every row through
`createMany` (fresh UUID ids, one identical `createdAt`), whereas `ADMIN`'s four blog rows still carry the seed's
own ids (`admin-blog-read`, …) from `prisma/seed.ts:137-146` — the original rows, never replaced.

**Conclusion of §4.5: the `ADMIN` rows were never written by the batch that recorded those migrations as applied,
and nothing in this repository removed them afterwards. They are missing, not deleted.**

### 4.6 Why they are missing — the ordering defect, measured live (every instant UTC, formatted in SQL)

| Instant | Event (measured, not narrated) |
| --- | --- |
| `2026-10-14T06:01:22.352Z` → `06:01:24.081Z` | `prisma migrate deploy` applies the **first batch: 56 migrations**, `applied_steps_count = 1` each — including `20260828093000_seed_admin_permission_grants`, `20261003160100_seed_financial_permission_grants` and `20261004160000_seed_financial_check_stage_permission_grants`. The catalogue's 75 rows are written **inside** this window (first `06:01:22.690Z`, last `06:01:24.081Z`) |
| **`2026-10-14T06:02:08.492Z`** | **the seed creates the eight `Role` rows** (`SUPER_ADMIN` … `VISITOR`) and the four BLOG grants for `ADMIN` + `SUPER_ADMIN` (`prisma/seed.ts:82-91`, `:131-169`). Grant state at this instant: **8 rows** |
| ⟹ the gap | **Every role-grant statement in that 56-migration batch ran 46 seconds before any `Role` row existed**, so its `CROSS JOIN "Role" … WHERE r.name = 'ADMIN'` / `'SUPER_ADMIN'` matched **zero rows** — precisely the failure mode `apps/api/prisma/seed-migration-replay.ts:1-27` documents, which even predicts "**8 grants in total**": the number this database held at 06:02:08Z |
| `2026-10-14T07:49:22Z` / `07:52:33Z` | the bootstrap tenant's module memberships and feature grants appear (`commerce`, `financial`, `hr`, `production` + `bom`/`check-request`/`leave`/`mission`/`purchase`) |
| **`2026-10-14T08:55:28.504Z`** | **`SUPER_ADMIN` gains 60 grants in one instant** (to its full 75). No `ADMIN` row appears, and there is **no** ledger row and **no** `AuditLog` event for this write (§4.5). Whoever did it repaired the SUPER_ADMIN half of the same defect |
| `2026-10-18T08:13:39Z` | `commerce.supplier.manage` → **`ADMIN` +1, `SUPER_ADMIN` +1** (that migration's own batch; `ADMIN` is granted *because by now the role exists*) |
| `2026-10-18T09:31:34Z` | `inventory.*` ×3 → `ADMIN` +3, `SUPER_ADMIN` +3 |
| `2026-10-23T14:21:16Z`, `2026-10-25T08:16:31Z`, `10:38:13Z`, `12:26:01Z`, `2026-10-26T11:56:39Z` | the later HR / announcement grants land for `ADMIN` / `EMPLOYEE` / `SUPER_ADMIN` exactly as their migrations were applied |
| `2026-10-27T17:48:47Z` | the last migration applied (`20261027204500_audit_log_actor_id_snapshot`) |

Two facts fall out of that table, and they are this phase's answer to the RBAC question:

1. **The mechanism for the missing `ADMIN` rows is the repository's own documented ordering defect, observed
   live**: the seed-owned grant migrations were applied *before* the seed created the roles, so they granted
   nothing. Every grant `ADMIN`, `EMPLOYEE` and `SUPER_ADMIN` holds today came either from `seed.ts`'s own BLOG
   rows or from a migration applied **after** the roles existed.
2. **The repair was performed piecemeal and only for `SUPER_ADMIN`** — the 60-grant write at
   `2026-10-14T08:55:28.504Z` — while the repository's *supported, self-certifying* path
   (`prisma/seed.ts:219-225` replay + `:281-287` assertion; `seed-migration-replay.ts:214-277`, `:523-543`) has
   never run against this database in a state that could satisfy its own assertion. Had it run,
   `replaySeedOwnedMigrationProvisioning` would have written the missing `ADMIN` rows (it executes the financial
   `ADMIN` block verbatim) and `assertSeedProvisioningComplete` would have refused to report success while any
   declared row was absent.

### 4.7 Root cause and remaining uncertainty, stated separately

**Root cause (established, evidence-backed): a genuinely missing assignment.** The
`financial.check.approve` permission exists in the catalogue; the guard compares permission *names*; and
`ADMIN`'s `RolePermission` rows for the seven financial remits have never been written in this tenant, because
the migrations that declare them ran 46 seconds before the `Role` rows existed and the only repair since then
targeted `SUPER_ADMIN`. Nothing in the refusal is a comparison defect, a missing catalogue row, a cache artifact
or a policy prohibition.

**Remaining uncertainty (bounded; it does not change the remedy):** the actor of the `SUPER_ADMIN`-only 60-grant
write at `2026-10-14T08:55:28.504Z` is **not identifiable from the database**. It left no
`_prisma_migrations` row and no `AuditLog` event, and its rows carry `gen_random_uuid()`-shaped ids with a single
identical `createdAt` — the signature of a bulk SQL/Prisma write outside every audited application path
(`updateRolePermissions` audits itself; `seed.ts`'s replay would have written both roles; the e2e provisioning
fixtures are idempotent `upsert`s that grant `ADMIN` too, and are documented as running against *disposable*
databases). The honest reading is that an **un-audited, out-of-ledger grant writer has operated on this
Development core database** — itself a finding worth recording, because the complete history of this tenant's
RBAC graph cannot be reconstructed from the repository plus the database alone.

**Alternative readings explicitly eliminated** (each tested above rather than asserted): a missing catalogue row
(§4.4); a guard or `perm`-claim defect (§4.2); a stale permission cache (§4.4 is a direct database read and
`getUserPermissions` reads the same tables); a deliberate policy prohibition (`roles.ts:247-259` and both
migrations declare `ADMIN` a holder); and a deletion by an as-yet-unnoticed code path (§4.5).

### 4.8 Remediation proposals — smallest valid, with what each costs

| # | Proposal | Type | Size | What it fixes | What it must NOT be confused with |
| --- | --- | --- | --- | --- | --- |
| **R0** *(prerequisite, read-only)* | Answer the one open question: which actor wrote the `SUPER_ADMIN`-only 60 grants at `2026-10-14T08:55:28.504Z`, and is any *other* declared grant missing for a reason other than the ordering defect? Suggested instruments, all read-only: the shell history / `.tmp-*` scripts from that date, `docker`/deployment logs, and a `measureSeedProvisioning` **read-only** diff (the function at `seed-migration-replay.ts:411-452` is pure `SELECT`; `compareSeedProvisioningExactly` at `:552-560` is where the exact two-directional comparison lives) | investigation | 0 writes | turns §4.7's uncertainty into a closed fact, and turns the repair from "restore seven rows" into "make the declared set hold, provably" | it is **not** a repair, and running the seed to "see what it says" is forbidden — the seed **writes** |
| **R1** | Restore the declared provisioning through the repository's own path: a **controlled** `db:seed` run against Development (`prisma/seed.ts` → `replaySeedOwnedMigrationProvisioning` → `assertSeedProvisioningComplete`). It is idempotent by construction (`ON CONFLICT … DO NOTHING` on every replayed statement) and it **self-certifies**: it refuses to report success while any declared grant is missing | data repair (no source change) | one command, the repo's designed instrument | `ADMIN` gains its 52 declared-but-unheld grants (including the seven financial ones); `SUPER_ADMIN` unchanged | **not** "grant the permission to one user". It restores the *catalogue's declared graph*. It also rewrites the bootstrap account's password hash (`seed.ts:230-251` re-states `passwordHash` on every run) — so it needs its own G-1 and a credential note, and the E2E opt-ins (`E2E_SEED_OPT_IN`, `E2E_SEED_ALLOWED_HOSTS`, `E2E_SEED_ALLOWED_DBS`, `seed.ts:32-78`) must be set deliberately, exactly as CI does |
| **R2** | Make the role-management write path expressable against the stored ids: `UpdateRolePermissionsDto.permissionIds` validated as `@IsString() @IsNotEmpty({ each: true })` (or `@IsIn` of the catalogue) instead of `@IsUUID('all', { each: true })`, plus a service-side existence/tenant check so a bad id is a 400 rather than a silent skip | source change (`apps/api/src/auth/rbac/**`) | small, but API-wide (the RBAC surface) | the product's *designed* way to make check access opt-in per tenant becomes usable at all | **not** a way to grant the seven to `ADMIN` by hand: `updateRolePermissions` is a **replace**, so a partial list would *remove* the rest of the role's grants — the caller must send the full intended set. It also needs its own G-1 and its own tests (below) |
| **R3** | Leave the data as it is and record the boundary as a product limitation | decision | none | nothing | **not recommended**: `roles.ts:247-259`, both migrations and the Financial preflight all declare `ADMIN` as a holder, so the tenant is in a state no path in the product can produce |

**Explicitly excluded, and why (these are the tempting shortcuts):** granting the permission with a Prisma
fixture (`test/fixtures/financial-check-provisioning.ts:57-78` — it grants `ADMIN` too, and it exists because the
same ordering defect broke a suite; running it against a shared Development database is not what it is for);
hand `INSERT`/`UPDATE` on `RolePermission`; bypassing or lowering the `SUPER_ADMIN`-cannot-be-assigned rule
(`hierarchy-validation.service.ts:48-51`); creating a new role, permission or user; activating audit producers or
draining `platform.audit.retained`.

### 4.9 Test matrix for the remediation

| Actor / case | Expected | Assertion site |
| --- | --- | --- |
| `SUPER_ADMIN` (holds all 75) on `POST /financial/check-requests/:id/decide` | 200 for the manager decision (already the recorded product behaviour) | `test/financial-check-issuance.e2e-spec.ts` |
| `ADMIN` **before** the repair | **403** `Insufficient permissions` on the same route — the recorded refusal | new case in the same suite (it is the regression the repair is for) |
| `ADMIN` **after** R1 | **200**, and `GET /rbac/:userId/permissions` lists `financial.check.approve` | same suite + `PermissionService.getUserPermissions` read-back |
| `EMPLOYEE` / `OPERATIONS_ADMIN` / `VISITOR` (0 or unrelated grants) | **403** — the repair must not widen anyone else | same suite |
| Self-approval: the requester holding `financial.check.approve` deciding their **own** request | refused (the "not self" rule the preflight records) | `check-issuance.service.spec.ts` (`action.enabled` / `action.reason`) |
| `PUT /rbac/roles/:roleId/permissions` with a **slug** id (R2) | 200 and the stored row ids match; with an unknown id → 400; with a **dataset the caller did not intend to reduce** → the replace semantics are documented in the test, not discovered in production | new `apps/api/src/auth/rbac/dto/rbac.dto.spec.ts` (note: **no such spec exists today** — the DTO is untested at the validator level, which is why `@IsUUID` vs slug ids survived) |
| Authorization metadata (the decorator's declared permission) | `Reflect.getMetadata('roles', …)` contains `FINANCIAL_CHECK_APPROVE` | already asserted: `check-request.controller.spec.ts:143`, `:232` |
| Declared-vs-held provisioning (both directions) | exact conformance of the migration-declared graph | `test/seed-conformance.e2e-spec.ts` (uses `compareSeedProvisioningExactly`, `seed-migration-replay.ts:552+`) — **disposable database only** |

---

## §5 Scheduled Phase 7.15 — status only, no interaction

Measured with the scheduler's own record (the `tasks` tool, `get`), at 2026-10-28T13:08Z:

| Field | Value |
| --- | --- |
| Schedule id | `sched_80d2c221-1b6d-4da0-8f44-83a3fb59487a` |
| Name | "PHASE 7.15 follow-up - historical outbox outcome collection (read-only)" |
| Created | `2026-10-27T18:28:33.834Z` |
| Next run (authoritative) | **`2026-10-28T16:15:00Z`** |
| State | **`PENDING`** — not yet due; ≈ 3 h 07 m remained when measured |
| Enabled / mode | `true` / `act`, `maxParallel: 1`, tags `phase-7.15`, `audit-outbox`, `read-only`, `development` |

Nothing was triggered, cancelled, rescheduled, duplicated or pre-empted. **The authoritative result may only be
read after `2026-10-28T16:15:00Z`**, from the run's own record and its deliverable
(`docs/reports/PHASE-7.15-HISTORICAL-OUTBOX-OUTCOMES.md`, §11 outcome table + the dated collection section), and it
must be kept **distinct from Phase 7.15A** — 7.15 is the nine historical audit-outbox events, 7.15A is a different
workstream; the two results are not interchangeable and neither may be used to close the other.

---

## §6 Safety, state preservation, and what this phase created

| Check | Measured |
| --- | --- |
| Repository / branch / HEAD | `E:\Ariya-Dev` · `ui-redesign` · `6ebdb4c` (unchanged) |
| `git status --porcelain` | **995 → 1004** entries (final measured state): the delta is exactly the 9 untracked files listed below — 8 probe artifacts plus this report |
| Hand-written source files modified during this phase | **0** — an mtime sweep of `apps/**/*.ts,*.tsx` (excluding `dist`, `generated`, `node_modules`) over the session window returned no file; the only recently touched paths are `apps/api/dist/**` and `apps/api/src/generated/**` from the 12:31Z build, which predates this phase and was not produced by it |
| Git operations | none: no stage, commit, push, stash, reset, checkout, clean |
| Database operations | **SELECT only**, all sessions opened `BEGIN READ ONLY` (server-enforced). No INSERT/UPDATE/DELETE, no `RETURNING`, no `FOR UPDATE`, no seed, no migration, no `db push`, no generated-client sync |
| Runtime operations | **none** — no PM2 command, no restart, no config change, and **no HTTP request to the API at all** (not even a health probe: every question was answerable from source and from the database) |
| Retained evidence | untouched: historical `AuditLog`/outbox rows, the 7.14 probe row, retained test users, business fixtures, `KEEP`-marked comments |
| Out of scope and untouched | `E:\ERP`, Production, `publish-work`, backups |

New untracked artifacts (all in the repo root, none imported by the application):

```
.tmp-720g-rbac-probe.cjs        .tmp-720g-probe-output.json
.tmp-720g-checksum-audit.cjs    .tmp-720g-provenance.json
.tmp-720g-grant-provenance.cjs  .tmp-720g-timeline.json
.tmp-720g-audit-trail.cjs
.tmp-720g-timeline-utc.cjs
docs/reports/PHASE-7.20G-HR-APPROVAL-AND-CHECK-REQUEST-RBAC-REVIEW.md   (this file)
```

---

## §7 Evidence index and reproduction

| Evidence | Where |
| --- | --- |
| The HR 422, the click, the row state | `docs/evidence/phase-7.20f/hr-leave.json` (`uiDecisionAttempt`, `productFinding`, `decision`) |
| The live delivery proof for the realtime half | `docs/evidence/phase-7.20f/hr-leave.json` + `docs/evidence/phase-7.20f/hr-leave/0{1..6}-*.png`, `runId=P720F-HR-LEAVE-20261028T124806Z` |
| The two refused RBAC provisioning attempts | `docs/evidence/phase-7.20f/check-request-boundary.json` (`attemptA`, `attemptB`, `divergence`) |
| The tenant's stored grants / catalogue ids / entitlement rows / ledger | `.tmp-720g-probe-output.json` (produced by `.tmp-720g-rbac-probe.cjs`) |
| The migration checksum audit (70/72 match) | `.tmp-720g-checksum-audit.cjs` output |
| Grant provenance + the migrations' live `ADMIN` enumeration | `.tmp-720g-provenance.json` |
| The absence of any grant-replacement audit event | `.tmp-720g-audit-trail.cjs` output |
| The corrected UTC timeline (grants, catalogue, roles, ledger, audit window) | `.tmp-720g-timeline.json` |

Reproduction (each command is read-only; no argument, no credential):

```powershell
cd E:\Ariya-Dev
node .tmp-720g-rbac-probe.cjs          # roles, grants, catalogue ids, ledger, entitlement
node .tmp-720g-checksum-audit.cjs      # which migration files changed after being applied
node .tmp-720g-grant-provenance.cjs    # when each grant appeared + the ADMIN enumeration now
node .tmp-720g-audit-trail.cjs         # grant-replacement audit events (expected: 0)
node .tmp-720g-timeline-utc.cjs        # the same timeline, formatted in SQL in UTC
```

---

## §8 Non-claims — what this phase does NOT establish

1. **No live E2E was run.** No browser session, no API write, no login. Everything about the HR defect's live
   consequence is read from the 7.20F artifacts, and everything about the RBAC state is read from the database.
2. **No fix is implemented.** `ApproveLeaveRequestDto` still lacks `@IsOptional()`; the `ADMIN` grants are still
   missing; `UpdateRolePermissionsDto` still demands UUIDs. §3.3/§4.8 are proposals, not changes.
3. **The `SUPER_ADMIN`-only restoration's actor is unidentified** (§4.7). The *state* it produced is measured;
   the *hand that produced it* is not.
4. **The two drifted-checksum migrations** (`20261017140100_seed_commerce_supplier_permission`,
   `20261026120000_announcement_audience_attachments_reads`) are recorded because the audit turned them up. Their
   drift is **not diagnosed** here and they are not the financial pair — this phase makes no claim about them.
5. **The stale `hr.e2e-spec.ts` block was read, not executed.** "That suite would fail today" is a source reading;
   the suite was not run because an e2e run writes to databases.
6. **`ADMIN`'s "52 declared-but-unheld"** counts `Permissions.*` references in `RolePermissions.ADMIN`; it is the
   code-side mirror, not the migrations' own declaration. The migrations' declaration is what the seed asserts
   against, and this phase verified only that the two financial statements' predicates match today.
7. **Nothing is claimed about Production or `E:\ERP`.** This is Development (`tenant-test-1`) throughout.
8. **The 7.20F PM2 incident is inherited context**, repeated here only as the blast-radius precedent for a DTO edit;
   its residual side effects were not re-investigated and are not re-certified by this phase.

---

## §9 Recommendation per issue

### Issue 1 — HR leave approval: **READY FOR G-1 REQUEST**

* **Contract settled by evidence**: `reason` is optional on approve (four independent statements, §3.2), and the
  Mission surface already carries the reviewed correction for the identical defect (§3.2 row 4).
* **Fix**: one decorator, `@IsOptional()`, with `@MinLength(1)` retained — optional, not loosened (§3.3).
* **Tests defined to file level**: T1-T6, with T1 being the assertion that fails today and T5 being the queue's own
  payload end to end (§3.5), plus the stale-expectation correction that must ship with it (T6).
* **Live acceptance defined with falsifiers** (§3.6), on a delivery path 7.20F already proved.
* **Approval needed**: G-1 for a one-line `apps/api/src` edit (it triggers the API's own rebuild/reload), plus the
  parallel decision on §3.4 (`{reason: ''}` → 422, recommended) so the test matrix records a decision.

### Issue 2 — Financial check-request RBAC: **INVESTIGATE FURTHER**

* **The question the phase was asked is answered**: this is a **genuinely missing assignment**, not a
  slug-versus-ID comparison defect — the guard compares permission *names* (§4.2). The slug-versus-UUID mismatch
  is real but lives only on the role-management **write** DTO (§4.3).
* **Root cause is named and measured**: the seed-owned grant migrations were applied 46 seconds **before** the
  `Role` rows existed, so their `ADMIN`/`SUPER_ADMIN` enumerations matched nothing — the repository's own
  documented Q1 ordering defect, observed live (§4.6). The only repair since then restored `SUPER_ADMIN` alone.
* **Why not yet a repair request**: one bounded fact is missing — **who** wrote the `SUPER_ADMIN`-only 60 grants at
  `2026-10-14T08:55:28.504Z` (no ledger row, no audit event, §4.7). Until that is closed, a repair cannot claim to
  restore *the* declared state rather than merely to make one route pass, and an un-audited grant writer operating
  on a live tenant database is itself something the operator should know about.
* **The bounded next step (R0, read-only, no writes)**: identify that writer from shell/deployment history and
  compute the **complete** declared-vs-held diff with the repository's pure-`SELECT` measurement
  (`measureSeedProvisioning`, `seed-migration-replay.ts:411-452`). Then raise **G-1 for R1** (a controlled
  `db:seed` on Development, which the repo designed for exactly this and which self-certifies), and **G-1 for R2**
  separately (the DTO id-format fix) — never as a substitute for R1.
* **Do not**: grant by fixture, hand-write `RolePermission`, lower the `SUPER_ADMIN`-cannot-be-assigned rule, or
  create roles/permissions/users (§4.8).

---

*Phase 7.20G closes with no source change and no runtime change: two issues separated, one declared
**ready**, one held for a single read-only fact — and the tenant's RBAC divergence documented as a
measured data-state defect rather than as a guard, a cache, or a comparison that was never there.*
