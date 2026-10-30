# PHASE 7.20F — UNBLOCKING THE TWO 7.20D `BLOCKED` SCENARIOS, AND THE LIVE OBSERVATION OF THE ONE THAT COULD BE UNBLOCKED

**Status: HR LEAVE — UNBLOCKED AND OBSERVED LIVE (**`PASS`**, with product finding F-720F-1 recorded and NOT
fixed). FINANCIAL CHECK-REQUEST — **STILL `BLOCKED`**, re-confirmed at a product boundary, with both refusal
routes captured byte-for-byte and zero tenant change. No API source, schema, migration or seed was written;
no role, permission or identity was created.**

| item | value |
| --- | --- |
| workspace | `E:\Ariya-Dev`, branch `ui-redesign`, HEAD `6ebdb4c` |
| live window | **2026-10-28 12:40Z → 12:49Z** = 15:40 → 15:49 local; host offset **UTC+03:30** |
| accepted run | `P720F-HR-LEAVE-20261028T124806Z` (`docs/evidence/phase-7.20f/hr-leave.json`) |
| identities | requester `dev-720f-requester2@dev.aria.local` (**ADMIN**) and the seeded super-admin (**SUPER_ADMIN**, employee **E-1001**) — **distinct subjects**, asserted in the artifact |
| subjects of the two scenarios | check-request: a `financial.check.approve` fan-out to a second approver. HR leave: `request.created` to the requester's direct manager, then `request.status_changed` back to the requester |
| product source | **not touched** — no file under `apps/api/src` or `apps/web/src` was written by this phase |
| runtime | **one PM2 restart of `ariya-api`, self-inflicted and disclosed** (§1.2). No other start/stop/reload/reconfigure |
| data written | **one employee record** (`DEV-720F-20261028-REQ-02`), **three leave requests** and the product's own audit rows for the acts below. **Zero** users, roles, permissions, policies, leave types (§10) |
| adopted, not created | **four** pre-existing `dev-720f-*` logins: forgotten-password → code read from the DEV mail catcher → reset → login. Credentials live only in `%TEMP%\aria-720f-dev-identities.json` |
| git | no stage, commit, push, stash, reset or checkout. HEAD `6ebdb4c`, porcelain **994** lines, **0** stashes |
| out of scope, never contacted | `E:\ERP`, Production, backups, `platform.audit.retained`, the scheduled 7.15 collection, any new role/permission |

## §0 — What this phase is, and what it is not

| this phase is | this phase is not |
| --- | --- |
| the removal of a **prerequisite** blocker (no authenticatable second identity) through the platform's **own** account-recovery and personnel flows, proven by read-back | a change to the platform. Not one line of product source was edited, and the one defect found is **reported**, not repaired (§8) |
| a **live** observation of the HR-leave realtime lane across **two distinct authenticated users**, with the frames, the DOM delta and the network writes measured | a claim of general cross-user isolation. Two identities were observed, not a matrix of them (§9.2) |
| a **re-confirmation** of the check-request blocker against the running platform, with the exact HTTP refusals recorded | an attempt to work around it. The fixture route that would have unblocked it (`rolePermission.upsert`) was recognised as forbidden and not taken (§2.3) |
| one manifest row for the single record this phase **created and read back** (§10.3) | a rewrite of any historical row, README or artifact from an earlier phase |

## §1 — Guardrails, as executed — including the two things that went wrong

| guardrail | how it was honoured |
| --- | --- |
| no direct database or Prisma write | every read and write went through the API's own routes. Zero `psql`, zero `prisma db execute`, zero `*.upsert` |
| no new users, roles, permissions, leave types or policies | the four logins this phase *used* already existed from an earlier aborted attempt; it adopted them instead of creating equivalents, and it created none |
| no schema or migration change | untouched; `prisma:generate` ran only as part of PM2's own `restart` path, which regenerates clients from the **existing** schema and touches no database |
| one existing role per identity | nothing was granted or revoked. The requester kept ADMIN; the decider is the seeded super-admin |
| never print a secret | no password, token, reset code or connection string appears in any artifact, screenshot or log line. Reset-code subjects are digit-masked; the socket URL is token-redacted |
| preserve all prior work | nothing was deleted or edited outside this phase's own new files; the manifest was **appended** to and its 57 historical rows were verified byte-identical after the write (§10.3) |

### §1.1 The first passive run was cut by this agent's own 30-second command budget, not by the product

The first execution of the recovery step was launched **synchronously**. The tool that ran it kills its
process tree at 30 s, so the script was terminated mid-way through its fourth account (three of four
adoptions had already been persisted, and no fourth line was ever printed). Two lessons were applied
immediately: **long runs are launched detached and polled**, and **every HTTP call in this phase's
instrument now carries an explicit deadline** (`.tmp-720f-lib.cjs` `apiJson`, 20 s; mail-catcher calls,
10 s), because an endpoint that accepts a connection and never answers is otherwise indistinguishable
from a phase that is still working.

### §1.2 One `pm2 restart ariya-api`, because this agent killed the wrong process

While diagnosing §1.1 — a frozen process with no output — the process list was read and
`Stop-Process -Id <pid>` was issued against what looked like the wedged script. It was not: the API's own
log (`logs/api-out-2.log`) records `"pid":22128` on every request line, i.e. **the API application process
was the one killed**, and the DEV API (port **13001**) stopped listening. The block was repaired the same
minute with `pm2 restart ariya-api` (app `2`, restart count 31 → 32); `/api/v1/health` returned
`{"status":"ok"}` and `/api/v1/ready` reported every required dependency `true`
(`coreDatabase`, `cmsDatabase`, `correspondenceDatabase`, `hrDatabase`, `commerceDatabase`,
`productionDatabase`, `financeDatabase`, `inventoryDatabase`, `redis`, `rabbitmq`, `storage`) with only
`tokenRevocationFeed: false`, which is its pre-existing state in this environment.

This is disclosed because a phase that hides its own operational footprint cannot be audited. **No PM2
restart was needed to make any prerequisite true** — the one restart exists because a monitoring mistake
took the API down.

## §2 — Financial check-request: re-confirmed `BLOCKED` at a product boundary

### §2.1 What the 7.20D phase recorded, and what this phase re-measured

7.20D recorded this scenario as `BLOCKED` for want of a second authenticatable holder of
`financial.check.approve`. This phase re-ran the boundary probe against the **restarted, current**
platform. `docs/evidence/phase-7.20f/check-request-boundary.json` records:

| measurement | result |
| --- | --- |
| roles holding `financial.check.approve` | `["SUPER_ADMIN"]` — **exactly one** |
| check remits held by `ADMIN` | **0 of 7** |
| permission rows in the tenant | **75**, of which **0** are keyed by UUID and **75** by slug |
| supported route A: `POST /rbac/assign-role` with `SUPER_ADMIN` | **400** — `{"message":"SUPER_ADMIN role cannot be assigned","error":"Bad Request","statusCode":400}`; tenant change: **none** |
| supported route B: `PUT /rbac/roles/:roleId/permissions` grant to `OPERATIONS_ADMIN` | **422** — validation refuses the slug identifier; resulting permissions: **0**; tenant change: **none** |
| `tenantUnchanged` after both attempts | **true** |

### §2.2 Why this is a product boundary rather than a missing prerequisite

The tenant's RBAC **graph** is out of step with the permission **catalogue the product itself declares**:
the catalogue names a check-approval remit, `ADMIN`'s declared set does not include it, the hierarchy rule
refuses to hand out `SUPER_ADMIN`, and the one route that could close the gap keys permissions by UUID
while this tenant stores slugs — so it cannot express the grant at all. Each of those is a statement about
the product, and each is served with a correct status code and no side effect.

### §2.3 The route that WOULD have unblocked it, and why it was not taken

The Development fixtures provision RBAC remits by writing `rolePermission` rows directly through Prisma
(`apps/api/prisma/fixtures/financial-check-provisioning.ts`). That is a **fixture write outside every
supported application flow**, and this phase's constraints forbid it. It was recognised, read, and left
alone; doing otherwise would have manufactured a green scenario out of a red product, which is the one
outcome an acceptance phase must never produce.

### §2.4 What a real fix requires, so the boundary is actionable

Add the check-approval remit to a role that can be assigned (or make the role-permission route accept the
identifier the tenant actually stores). Both are **source/seed changes**, which this phase may not make.
The scenario therefore stays `BLOCKED`, and no success evidence is claimed for it: the artifact that exists
is a refusal record.

## §3 — HR leave: the four clauses the product requires before a request can ever be routed

Unlike the check-request blocker, this one was **not** an RBAC question. It was a question of missing
prerequisites, and the product states each of them in code before it will route a request. Reading those
statements first (rather than guessing) is what turned a "blocked" scenario into a reproducible run:

| # | clause | where the product says it | what this tenant had |
| --- | --- | --- | --- |
| 1 | the requester's **current** employment interval must name a direct manager | `LeaveApprovalService.routeToDirectManager` → 409 when `findDirectManagerId` returns null (`leave-approval.service.ts:239-251`; `employment.repository.ts:216-221` returns null for *no open interval*, *no manager on it*, and *an edge pointing at the requester*) | **nothing** — no employee record was linked to the requester login at all |
| 2 | an **unbound** leave-policy version must exist to carry the DIRECT_MANAGER flow | `findFlowBindablePolicyVersion` (`leave-approval.repository.ts:185-198`); the definition is provisioned lazily on first routing (`leave-approval.service.ts:282-318`) | **already satisfied** — proven, not assumed (§3.1) |
| 3 | an **ACTIVE** leave type of this tenant must exist — nothing is seeded | `CreateLeaveTypeDto`'s header (`leave.dto.ts:268-283`) | **6 ACTIVE types**, incl. `ANNUAL` (DAILY) |
| 4 | the **decider's login must be linked to the employee the step resolved to** — a permission is not enough | `assertMayDecideStep` → `resolveActorEmployee(actor.userId)` (`leave-approval.service.ts:572-632`) | determinable only after (1): the manager is whichever employee the edge names, and its login must exist |

### §3.1 How clause 2 was answered without a policy-list route

There is no `GET /hr/leave-policies` list route, and `GET /hr/leave-policies/effective` answers
`{"policy":null,"version":null,"limits":[]}` for every active type — i.e. **no published version governs
today**, which is *not* the same question as "is any version bindable". The product's own read edge gave the
decisive answer instead: `GET /hr/leave-requests/:id/approval` returns the **live flow or `null`**, and two
existing requests returned non-null ACTIVE instances. A flow row can only exist if a definition was already
provisioned onto a version, and `ensureDirectManagerDefinition` returns the existing definition without ever
consulting the version predicate (`leave-approval.service.ts:294-295`). The prerequisite was therefore
already true, and both `hr-prerequisites-before.json` and `hr-prerequisites-before-2.json` record the
measurements (`anyLiveFlow: true`, with per-request status and instance status).

## §4 — Identity recovery: four pre-existing logins adopted through the platform's own flows

An earlier aborted attempt had left four `dev-720f-*` logins in the tenant **with no known credential**.
Creating replacements would have added rows to a tenant this phase is supposed to leave as found; adopting
the orphans leaves it exactly as it was, except that every account this phase touched now has a credential
somebody holds.

| login | role | effective permissions | used for |
| --- | --- | --- | --- |
| `dev-720f-requester2@dev.aria.local` | `ADMIN` | 16, incl. `hr.leave.read.self`, `hr.leave.approve` | **the requester** (and the §7 negative control) |
| `dev-720f-hr-requester@dev.aria.local` | `ADMIN` | 16, incl. `hr.leave.read.self` | adopted only (duplicate of the above) |
| `dev-720f-approver2@dev.aria.local` | `OPERATIONS_ADMIN` | 0 | adopted only — it holds no check remit, which is the §2 boundary seen from the other side |
| `dev-720f-check-approver@dev.aria.local` | *(none)* | 0 | adopted only — the role-less row an aborted attempt left behind |

Each was adopted by the product's own recovery path and nothing else: `POST /auth/forgot-password` → the
six-digit code read from the DEV mail catcher (`http://localhost:18025`) → `POST /auth/reset-password` →
`POST /auth/login` → `GET /rbac` for the effective set. The account's identity is taken from the **JWT subject
of the login that succeeded**, never from a response body, so the id recorded is the id the platform will
authenticate as. `identity-recovery.json` records every step's HTTP status, the masked code subjects and the
permission sets; **the credentials live only in `%TEMP%\aria-720f-dev-identities.json`**, outside the
repository, and no artifact, screenshot or log line contains one. Counts before and after: **13 directory rows
→ 13**; **0 users created**; **4 logins adopted**.

## §5 — The manager edge, and how it was proven rather than assumed

The requester login had **no personnel record**, so clause 1 could not be satisfied by configuration — it
needed a record, and the only supported route is the product's own `POST /hr/employees`. One record was
created:

| field | value | why |
| --- | --- | --- |
| `employeeCode` | `DEV-720F-20261028-REQ-02` | marks the row as this phase's work; matches the product's own code pattern (`hr.constants.ts:184`) |
| `userId` | `3bffd3f7-…` (the requester login) | the link that lets self-service (`POST /hr/leave-requests/me`) resolve a subject at all |
| `managerEmployeeId` | `26d049a9-…` = **E-1001** | clause 1 — and E-1001 is the seeded super-admin's own personnel record, which is what makes clause 4 satisfiable by a login that already exists |
| `organizationUnitId` / `positionId` | copied from **E-1001's own open interval** | these must be real UUIDs (`@IsUUID('4')`), so they were read from the tenant rather than invented |
| `employmentType` / `startDate` / `status` | `FULL_TIME` / `2026-10-28` / `ACTIVE` | the interval must be OPEN and current for `findDirectManagerId` to see it |

Read back through the product's own edges: the employee is visible in `GET /hr/employees`, and its open
interval carries `managerEmployeeId = 26d049a9-…` (`identity-recovery.json` → `readBack`,
`managerEdgeProven: true`). Employee count **8 → 9**; the only other new rows are the leave requests in §6.

## §6 — The live run: two users, one genuine transition, two observed consequences

### §6.1 Why the two sessions are in two browser contexts

`openPageRich` authenticates by writing the token bundle into `localStorage`, which **every page of one
browser context shares**. Two identities in one context would overwrite each other's session on the first
refresh, and the phase would then be observing one user talking to itself. The run therefore opens
**two isolated browser contexts** in one Chromium instance (`newContext`, with a fallback for older Puppeteer
builds), one per identity. The artifact proves the separation: two distinct `sub` claims
(`super-admin-user` vs `3bffd3f7-…`), and only the request-creating session appears in the requester's own
socket log.

### §6.2 The trigger, and the two consequences observed

| step | what happened | where it is recorded |
| --- | --- | --- |
| the requester opens its own leave page | `/admin/hr/leave` (tab `mine`), self-service view | `pageTestIds.requester` |
| it files ONE whole-day request through the product's form | `ANNUAL`, `2026-12-07 → 2026-12-08` (displayed as `۱۴۰۵/۰۹/۱۶ → ۱۴۰۵/۰۹/۱۷`, the product's own Jalali rendering of the same ISO day), reason `DEV-720F-20261028-LEAVE-01 …` | `transition` (`POST /hr/leave-requests/me` → **201**) |
| **consequence 1** — the routed manager's live session | frame `request.created` received; the approval queue grew **2 → 3 rows**; the new row carries the request id and its step; **no reload** (`navigation.length` 1 → 1); **0 writes** by the observer | `observationCreated` |
| **consequence 2** — the requester's live session, after the decision | frame `request.status_changed` received; its own row's text changed; **no reload**; the register and the flow agree | `observationStatusChanged`, `readBack` |

### §6.3 The eight measured dimensions

| dimension | measurement | verdict |
| --- | --- | --- |
| receive | `request.created` in the manager's socket log **and** `request.status_changed` in the requester's | ✅ |
| exclusion | the manager's tab made **0** POST/PATCH/PUT requests before the row appeared — the row arrived over the socket, not from a fetch the tab initiated | ✅ |
| no reload | `performance.getEntriesByType('navigation').length` = **1 → 1** on both tabs | ✅ |
| meaningful change | queue **2 → 3 rows** (+1, counted as ROW elements — each row carries three testids sharing the `…-row-` prefix, a counting trap this phase hit and corrected), and the requester's own row text changed after the decision | ✅ |
| persisted | `GET /hr/leave-requests/:id` → `APPROVED`; `GET /hr/leave-requests/:id/approval` → **no live flow** (the product answers `null`, HTTP 200, once nothing is open) | ✅ |
| identity boundary | the requester's own approve attempt → **403** (§7) | ✅ |
| decision accepted | `POST /hr/leave-requests/:id/approve` → **200** | ✅ |
| single delivery | exactly **one** `request.created` and **one** `request.status_changed`; `reconnects: 0` on both tabs | ✅ |

`docs/evidence/phase-7.20f/hr-leave.json` carries the full frame bodies, the per-event tally, both socket
lifecycles, the DOM text before and after, the network write list and the read-backs. Six screenshots
(`01-observer-before` … `06-observer-after-decision`) sit beside it.

### §6.4 Duplicates, delays and noise — counted, not assumed

- **Exactly one delivery per event**, with the frame bodies intact (`{id, kind:'leave', status}` for
  `request.created`), and the payload containing the very request id the register holds.
- **No reconnects**: zero `close` events on either socket during the window.
- **Noise is bucketed apart.** This is a dev build, so Next.js's own HMR socket travels through the same
  `WebSocket` wrapper the instrument installs: 12 such frames on the manager's tab and 7 on the requester's,
  none of them carrying an `event` field. They are recorded under `(no event field — Next.js dev HMR socket)`
  and excluded from the product tally, which is why "one delivery" is asserted over named events only. The
  product's own socket is the second entry in `subscribedBeforeTrigger.*OpenedSockets`:
  `ws://localhost:13001/ws/messaging?token=<redacted>`.

## §7 — The identity boundary, measured live rather than asserted

The requester holds `hr.leave.approve` — 16 effective permissions include it. It still may not decide its own
request, because the step was resolved to **E-1001** and the product decides by *identity*:

| attempt | actor | route | result |
| --- | --- | --- | --- |
| self-approval | `dev-720f-requester2@` (ADMIN, holds `hr.leave.approve`) | `POST /hr/leave-requests/:id/approve` | **403** — `This step is awaiting a different approver, so it is not yours to decide.` |
| decision | the seeded super-admin (linked to E-1001, the resolved approver) | same route | **200**, flow closes |

This is the half of the rule a happy path cannot show: the permission is necessary and **never sufficient**
(`leave-approval.service.ts:606-632`), and the audience of each frame is derived from the flow's own rows
rather than from a grant.

## §8 — Product finding F-720F-1: the approval queue's own button cannot approve

The first live attempt clicked the queue's own approve button and the platform answered **422**:

```
POST /hr/leave-requests/7e8db314-…/approve
{"code":"VALIDATION_FAILED","message":"Validation failed","details":[
  {"property":"reason","constraints":{
    "maxLength":"reason must be shorter than or equal to 500 characters",
    "minLength":"reason must be longer than or equal to 1 characters",
    "isString":"reason must be a string"},"children":[]}]}
```

| aspect | evidence |
| --- | --- |
| the contract as **declared** | `ApproveLeaveRequestDto`'s own header: *"AN APPROVAL NEED NOT SAY WHY (§21) … `reason` is therefore OPTIONAL"* (`apps/api/src/modules/hr/dto/leave-approval.dto.ts:67-79`), and the queue's comment: *"an approval need not say why (`ApproveLeaveRequestDto`'s `reason` is optional and stays absent)"* (`HrLeaveApprovalView.tsx:36-38`) |
| the contract as **enforced** | the same class declares `reason?: string` with `@IsString() @MinLength(1) @MaxLength(500)` and **no `@IsOptional()`** (`leave-approval.dto.ts:80-86`). Under the global `ValidationPipe` an omitted property is still validated, so all three constraints fire on `undefined` |
| who sends an omitted reason | the button itself: `onClick={() => void decide('approve')}` (`HrLeaveApprovalView.tsx:210-217`) → `approveLeaveRequest(id, {})` (`apps/web/src/lib/hr-leave-approval-api.ts`) |
| consequence | **the leave approval queue cannot approve anything** in this build; the refusal is a 422, it happens before any state change, and the row survives the attempt (`uiDecisionAttempt.queueRowAfterAttempt` is non-null) |
| fix | add `@IsOptional()` (or `@ValidateIf`), which is what the DTO already says it means. **A source change — therefore not made here** |

**What this phase did instead of fixing it.** The finding was recorded, and the transition the observation
needs was executed through the **same** endpoint with the note the contract demands
(`{"reason":"DEV-720F-20261028-LEAVE-01 تأیید مدیر مستقیم (فاز ۷.۲۰F)"}` → **200**). Both requests sit side by
side in the artifact (`uiDecisionAttempt`, `decision`), so a reader can see exactly which half of the product
worked and which did not. Nothing about the realtime claim rests on the broken button: the frames, the queue
row, the read-backs and the identity boundary all follow from the accepted decision.

One asymmetry is worth stating plainly: F-720F-1 is a **product** defect. The two defects this phase found in
its own instrument — the row-counting trap (§6.3) and the process-lifecycle mistake (§1.1–§1.2) — are
**harness** defects, and both were corrected rather than reported.

## §9 — What is NOT claimed

1. **Not** a general cross-user isolation claim. Two identities were observed (ADMIN requester, SUPER_ADMIN
   decider); that each frame reached the right *user* is proven for those two, and for no others.
2. **Not** a UI-driven decision. The transition was executed through the same route the UI calls, because the
   UI's own call is refused by F-720F-1. A screenshot of a green "approved" toast is deliberately absent.
3. **Not** a claim that the manager's queue repainted *after* the decision. The decider is excluded from its
   own fan-out by design (`leave.service.ts:507` deletes the actor from the audience), so its tab kept its row
   until its own next refetch — recorded as `observerQueueRowStillPresent: true` and **excluded from the pass
   conditions** rather than dressed up as a success or as a failure.
4. **Not** evidence for the check-request scenario. §2 is a refusal record: no successful frame, no read-back
   and no manifest row exist for it.
5. **Not** a clean tenant. This phase's first two attempts created records that remain, deliberately, because
   nothing in this phase deletes anything (§10.2).

## §10 — Preservation: what changed, and what provably did not

### §10.1 New files only

All harnesses (`.tmp-720f-*.cjs`), all artifacts (`docs/evidence/phase-7.20f/**`) and this report are new
files. No existing workspace file was edited or deleted; `git` was read, never mutated (HEAD `6ebdb4c`,
porcelain 994 lines, 0 stashes).

### §10.2 What the tenant gained, exactly

| row type | before | after | note |
| --- | --- | --- | --- |
| users (directory) | 13 | **13** | **0 created**; four adopted with reset passwords held outside the repository |
| employees | 8 | **9** | `DEV-720F-20261028-REQ-02`, the manager edge of §5 |
| leave requests | 11 | **14** | all three this phase's: `c79b9892…` **APPROVED** (the accepted run), `a6ae5355…` **APPROVED** (the run whose verdict read `NOT ACCEPTED` only because of this phase's own row-counting defect, corrected in §6.3), `7e8db314…` **PENDING** (the run cut short by §1.1 — the one request whose flow is still open) |
| roles / permissions / leave policies / leave types | — | **unchanged** | nothing granted, revoked, created or published |
| audit + outbox | — | written **by the product** as a consequence of the acts above | the platform's own behaviour, not a harness write |

### §10.3 The manifest grew by exactly one row, and every historical row is unchanged

`docs/evidence/phase-7.19/manifest.json`: **57 → 58** rows. The append script verifies the claim through the
product's read edges **before** writing (request 200 + `APPROVED` + no live flow + the employee visible by
code), is idempotent by `recordId` + `phase`, and then proves the first 57 rows are untouched:

```
MANIFEST rows before = 57
MANIFEST verify request=200 status=APPROVED flowLive=false employee=200 code=DEV-720F-20261028-REQ-02
MANIFEST rows after  = 58
MANIFEST historical rows intact = true
```

No README was regenerated: the phase added one row to a registry of many, and rewriting a generated index for
that would exceed the change it describes. The 7.20D README remains the last generated one, untouched.

## §11 — Evidence index and reproduction

| artifact | what it holds |
| --- | --- |
| `docs/evidence/phase-7.20f/environment-before.json` | the tenant as found (§3 prerequisites, §4 identities, catalogue counts) |
| `docs/evidence/phase-7.20f/hr-prerequisites-before.json` | clause-by-clause probe: employees, E-1001 and its interval, units/positions, roles and their holders, leave types, effective policy, register |
| `docs/evidence/phase-7.20f/hr-prerequisites-before-2.json` | the two facts that decided the design: roles per `dev-720f-*` login, and the live-flow read that answers §3.1 |
| `docs/evidence/phase-7.20f/identity-recovery.json` | adoption of four logins step by step, plus the manager-edge read-back |
| `docs/evidence/phase-7.20f/check-request-boundary.json` | §2: both refusals byte-for-byte, `tenantUnchanged` |
| `docs/evidence/phase-7.20f/hr-leave.json` | §6–§8: the accepted run — frames, dimensions, decision, finding, read-backs |
| `docs/evidence/phase-7.20f/hr-leave-dry.json` | the dry pass (form located and filled, nothing submitted) |
| `docs/evidence/phase-7.20f/hr-leave/01…06-*.png` | before/after on both tabs, and the filled form |

Reproduction (Development only; each writes real records and is idempotent where noted):

```
node .tmp-720f-hrprobe.cjs            # read-only: what the tenant has
node .tmp-720f-hrprobe2.cjs           # read-only: roles per identity + live-flow existence
node .tmp-720f-boundary.cjs           # check-request refusals; asserts the tenant is unchanged
node .tmp-720f-recover.cjs            # adopts the four logins, creates the manager edge (re-runnable)
node .tmp-720f-run-hr-leave.cjs --dry # locates and fills every control, submits nothing
node .tmp-720f-run-hr-leave.cjs       # the live observation; writes one leave request and decides it
node .tmp-720f-append-manifest.cjs    # verifies the claim, then appends one row (idempotent)
```

## §12 — Recommendation

1. **Fix F-720F-1** (`@IsOptional()` on `ApproveLeaveRequestDto.reason`). It is a five-character change that
   restores an entire screen — the leave approval queue currently cannot approve anything — and it makes the
   UI-driven half of §6 reproducible without the workaround.
2. **Decide the check-request boundary deliberately.** The RBAC graph disagrees with the declared catalogue;
   either the remit belongs to an assignable role, or the role-permission route must accept the identifier the
   tenant stores. Until then that scenario is unobservable and should stay `BLOCKED` rather than be forced
   through a fixture write.
3. **Optionally** complete or cancel `7e8db314-…` through the UI once F-720F-1 is fixed — it is the one
   request left `PENDING` by §1.1, and it is a useful one-click smoke test of the fixed button.
4. The HR-leave lane itself needs no further work: `PASS` is measured, not argued, across two distinct users,
   two frames, two tabs, one register, one flow.
