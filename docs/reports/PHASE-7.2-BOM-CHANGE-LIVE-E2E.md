# Phase 7.2 — BOM-change Cross-User Browser E2E

**Status: `LIVE E2E PASS`**

| | |
| --- | --- |
| Date | 2026-10-27 |
| Repo / branch | `E:\Ariya-Dev` · `ui-redesign` |
| HEAD | `6ebdb4cab95fe757caa791705449156e3ca13481` (unchanged; nothing staged, committed, pushed, reset, checked out or stashed) |
| Dev stack | web `next dev -p 13000` (PID 25876) · API `nest start --watch` → `node --enable-source-maps E:\Ariya-Dev\apps\api\dist\main` (PID 28496 → 16252, see §2.4) |
| Dev databases | container `ariya-dev-postgres` on host port **15433**, role `aria_user`, `production_db` + `core_db` |
| Harness | `apps/web/production-bom-change-live-e2e.mjs` (new, untracked) |
| Evidence | `apps/web/p72-live-p72-mvqay6qi.json` (GREEN run) |
| Automated regression | API `bom-change` suite **108/108** · web `production` + change-api **95/95** |

This phase proves the **whole BOM-change round trip across two signed-in people on the real socket**:
a request with a real item delta is created and submitted by one person, the second person's page
learns about it from the socket and re-reads the authorized route **without a reload**, that person
decides, and the first person's page learns about the decision the same way. Each claim is a
conjunction of (a frame received) + (a new authorized read) + (a DOM node whose value moved) + (a
page sentinel that a navigation would have destroyed).

---

## 1. What was asked, and the guardrails that were kept

§1–§9 of the brief. Kept in full:

* **Environment protected.** Only `E:\Ariya-Dev` and the dev stack were touched. `E:\ERP`, the
  `aria-erp-*` production stack (host ports 3000 / 3001 / 5433 / 80 / 6379 / 5672), its volumes and
  its backups were never read from or written to. No `stage`, `commit`, `push`, `reset` or
  `checkout`. No migration, schema change, new role, new permission, new grant, new credential and
  no new workflow.
* **Identity before every write.** §2 below is the process/connection/tenant evidence, taken
  *before* the first fixture: the API's own command line, the databases this harness's clients reach,
  the tenant the target rows belong to, and `pg_stat_activity` on the dev Postgres.
* **The realtime infrastructure was used as it is.** No parallel event, no stub policy, no relaxed
  validation, no change to `RealtimeProvider`, `ConnectionRegistry`, the fan-out service or any
  guard — **no source file was modified at all** in this phase (§14).
* **A single frame is never treated as proof**, and nothing that was not run is called PASS.

---

## 2. Environment identity

### 2.1 Git, before and after

| Reading | Before | After |
| --- | --- | --- |
| `HEAD` | `6ebdb4c` (`ui-redesign`) | `6ebdb4c` (`ui-redesign`) |
| staged / stashes | 0 / 0 | 0 / 0 |
| modified tracked files | 250 | 250 |
| untracked files | 523 | 530 (+7: the harness, five evidence JSONs and this report) |

The 250 tracked modifications are the user's own WIP: every sampled file's mtime pre-dates this
session (`ProductionBomChangeDetailView.tsx` 2026-10-26 22:03, `bom-change.service.ts` 2026-10-26
21:37, `attendance.service.ts` 2026-10-27 07:42, `docker-compose.yml` 2026-10-25 22:21).

### 2.2 Servers (host ports, read-only)

```
13000  → PID 25876  node  next dev -p 13000            (apps\web)
13001  → PID 28496  node  --enable-source-maps E:\Ariya-Dev\apps\api\dist\main
        parent      node  E:\Ariya-Dev\node_modules\@nestjs\cli\bin\nest.js start --watch
```

`dist` is the watch build's own output and is **newer** than its sources
(`dist/modules/production/bom-change/bom-change.service.js` 2026-10-27 00:27 vs
`src/.../bom-change.service.ts` 2026-10-26 21:37), and the compiled file contains
`registry.publishToUsers([...audience], 'request.status_changed', …)` — so the running API is the
code under review, not a stale build. The web side is `next dev` (Turbopack), so the views under
test are the worktree's own sources.

### 2.3 Databases the run talks to (its own clients, not a guess)

```
production_db | aria_user    (apps/api/.env.local → PRODUCTION_DATABASE_URL, host port 15433)
core_db       | aria_user
pg_stat_activity (172.22.0.1 = this host): commerce_db 1, core_db 5, hr_db 2,
production_db 1, correspondence_db 2, finance_db 1, inventory_db 1, cms_db 1, observability_db 1
```

### 2.4 One environment event, recorded because it changed the run

The dev API **restarted itself** mid-session (its port owner moved from PID 28496 to PID 16252). One
harness attempt died on it with `fetch failed` exactly while calling `/auth/login` for a fixture; the
harness now retries transport failures (§7 of the harness header) and the change is reported here
rather than hidden. The GREEN run's preflight re-read the identity and the baseline after that
restart.

### 2.5 Tenant, permissions and entitlement (read from the database, not assumed)

* One tenant: `tenant-test-1`.
* `production.bom.read` / `.manage` / `.approve` exist and are carried **only** by `SUPER_ADMIN`
  (75 permissions). `EMPLOYEE` carries 7 permissions, **none** of them `production.*`.
* `ModuleFeature(production, bom, enabled)` + `ModuleFeatureGrant(tenant-test-1, production/bom)`
  exist, so the `ModuleEntitlementGuard` on the BOM-change routes is satisfied for this tenant.

---

## 3. The target: a REAL BOM with a REAL item (the old blocker, resolved by looking)

Earlier phases recorded the BOM-change blocker as *"there is no valid BOM that has an item"*. The
dev database says otherwise — and it also says what the real blocker was.

```
BomHeader 9f7ee6ae-5047-471a-b0e0-4bff22d39d6a  «اقلام پروژه شماره 1»  DRAFT      proj-100/tree-10  1 item
BomHeader 6dcbdf74-91b3-4025-91de-89f5a83105f1  «اقلام پروژه شماره 2»  SUBMITTED                     1 item
BomItem   ae01d144-927c-40ed-982e-7c5e29106bea  bom 9f7ee6ae  «قطعه براکت اصلی»  drawing 1  spare 0
BomChangeRequest 13c9c6fd-…  DRAFT  requester super-admin-user  approver approver-user-1  0 items
```

The pre-existing change request sits in `DRAFT` with **zero detail rows**, and the submit route's own
conditional write fails on `items: { some: {} }` with `ITEMS_REQUIRED`
(`bom-change.service.ts`:714–727). So the missing piece was never "a BOM with an item": it was **a
detail row on the change request itself**.

Two facts about that row were left **exactly as found**: it is still `DRAFT`, and its approver
`approver-user-1` carries no `production.*` permission (only `SUPER_ADMIN` does). Nothing was
"fixed", granted or re-pointed — §6 says to use the roles and permissions that exist.

| Use | Value | Note |
| --- | --- | --- |
| Target BOM | `9f7ee6ae-5047-471a-b0e0-4bff22d39d6a` | DRAFT; `proj-100` / `tree-10` are copied onto the request by the service, never sent on the wire |
| Target item | `ae01d144-927c-40ed-982e-7c5e29106bea` | belongs to that BOM — checked by the harness before it runs |
| Approver | `admin@localhost` → `super-admin-user` | already holds `production.bom.approve`; an existing account, no grant invented |
| Tenant | `tenant-test-1` | |
| Disposal | none | the BOM, its item and the pre-existing request were not modified |

---

## 4. Fixtures: how little, and why exactly that much

| Fixture | Role used | Purpose | Fate |
| --- | --- | --- | --- |
| `p72req-<run>@aria.test` | `SUPER_ADMIN` (**existing**) | the requester: needs `production.bom.manage` to create and submit, and `production.bom.read` to open the page | deleted in `finally` |
| `p72ctl-<run>@aria.test` | `EMPLOYEE` (**existing**, no `production.*`) | the unauthorized third party of §11, with a live socket of its own | deleted in `finally` |

No new role, permission or grant: two ordinary users linked to roles that already exist — the shape
the earlier realtime harnesses used (the `.tmp-rt63/65/67b/68b.cjs` files in the repo root, which is
also where the leftover `*@aria.test` accounts in the dev database come from; five of those are
**not** deleted here, because they are not this run's rows).

Passwords are minted per run in memory and never printed. Both fixtures signed in through the **real
login form** in a real browser, each in its own browser context, so each session has its own
`localStorage` and its own bearer token:

```
[p72 +3.4s]  recorders armed (the falsification page is a real socket with a gate)
[p72 +3.4s]  requester: opening the login form
[p72 +10.0s] requester: form -> {"ok":true,"value":{"emailSet":true,"passwordSet":true,"submitted":true}}
[p72 +10.8s] requester: landed on /
[p72 +21.2s] approver: landed on /
[p72 +32.9s] control: landed on /
```

The sign-in is the real form — native `HTMLInputElement.value` setter + `input` event + click on the
form's own submit button — issued as one page call under a hard ceiling, because a dev-mode page that
is compiling a route can be busy inside a single CDP call for minutes (§15, measurement problem 1:
that is a measurement problem, not a product one).

---

## 5. Step 1 — create, and add a detail row (through the real routes)

Both calls are issued **from the requester's own authenticated page** with that page's own bearer
token (`localStorage['aria_access_token']`), which is how the app's own client calls the API
(`apps/web/src/lib/core-http.ts`).

```http
POST /api/v1/production/bom-change-requests
{ "bomId": "9f7ee6ae-5047-471a-b0e0-4bff22d39d6a",
  "title": "PHASE72-p72-mvqay6qi-bom-change",
  "approverUserId": "super-admin-user",
  "notes": "PHASE72-p72-mvqay6qi-note" }
→ 201  id 76777513-b1d9-4d44-aed7-b610dcffa917   status DRAFT
       requesterUserId f6877743-ca89-4a13-b599-4be789cd8671   approverUserId super-admin-user
       projectRef proj-100   productTreeRef tree-10      (copied off the BOM, never sent)
```

```http
POST /api/v1/production/bom-change-requests/76777513-…/items
{ "bomItemId": "ae01d144-927c-40ed-982e-7c5e29106bea",
  "changeType": "QUANTITY_CHANGE",
  "drawingCoefficientDelta": 3 }
→ 201  item 8295baa4-5f94-4fa2-9dcf-1afb4a76c463
```

**The precondition is verified before anything is submitted** — the harness re-reads the request from
the API and requires at least one row:

```
GET /api/v1/production/bom-change-requests/76777513-…  → 200   status DRAFT   itemRows 1
     row: bomItemId ae01d144-…   changeType QUANTITY_CHANGE
          originalDrawingCoefficient 1   originalSpareCoefficient 0   ← snapshot taken from the ITEM
          drawingCoefficientDelta 3      spareCoefficientDelta null
```

A successful create alone is never treated as ready: the row above is what the submit gate needs, and
it is what the evidence shows.

---

## 6. Step 2 — the same detail view, in three sessions

`/admin/production/changes/76777513-b1d9-4d44-aed7-b610dcffa917`, opened in

1. **the requester's page** (own session),
2. **the approver's page** (own session),
3. **the falsification page**: a *second* tab of the **approver's own session**, whose socket is real
   but whose inbound frames are **not dispatched to the application** while `window.__p72gate` is true
   (§8).

All three rendered `production-bom-status-DRAFT`, and each one had genuinely opened sockets — the
recorded URLs are the proof, not a flag:

```
ws://localhost:13000/_next/hmr?id=…                                  (Next dev HMR)
ws://localhost:13001/ws/messaging?token=eyJhbGciOiJSUzI1NiIs…        (the app's realtime channel)
```

The harness refuses to continue unless the approver's page and the falsification page each show at
least one opened socket, and unless the falsification page starts with its gate **unarmed** — an arm
that was already deaf before the event would prove nothing.

---

## 7. Step 3 — the requester submits, the approver learns it from the socket

The submit is a **UI click** on `[data-testid="production-change-submit"]`.

**On the requester's own page** (the actor, so no frame is expected):

```
production-bom-status-SUBMITTED      frames for this request: 0      sentinel: 1
```

**On the approver's page**, whose socket received exactly this frame:

```json
{"event":"request.status_changed",
 "data":{"id":"76777513-b1d9-4d44-aed7-b610dcffa917","kind":"bom-change","status":"SUBMITTED"}}
```

| Signal | Value |
| --- | --- |
| frame received | `request.status_changed`, id = this request, status `SUBMITTED` |
| **new authorized read** | `+1` `GET /api/v1/production/bom-change-requests/76777513-…` |
| **DOM** | status node `production-bom-status-SUBMITTED`; «ارجاع برای تایید — هنوز نظری ثبت نشده است.» |
| **no reload** | in-page sentinel `1` (a navigation would have destroyed it) |
| the screen followed the state | the approve button, absent on `DRAFT`, is now offered |

That is the whole chain: server-side transition → frame on that user's own socket → the view re-runs
its authorized read → the DOM shows the new state, with no page reload and no polling.

---

## 8. Falsification: the same event, in a page that cannot hear it

A PASS is only worth something if the same test can fail. The falsification page is the **approver's
own session in a second tab**, so its socket and token are identical to the page that just passed —
the only difference is a switch the test itself controls.

`window.__p72gate` is a recorder that replaces the **descriptors of
`WebSocket.prototype.onmessage`/`onopen`** and wraps `addEventListener`, so **every** inbound frame is
copied into `__p72frames` (with a timestamp) for *both* of the ways an app can subscribe. While the
gate is armed the frame is recorded and then **swallowed** — the app's own handler is never called.
The gate is armed for one narrow window: before the publish and up to the deadline of the assertion.

Result for the identical publish:

| | approver's page (ungated) | falsification page (gated) |
| --- | --- | --- |
| frame at the socket | yes | **yes** — same payload, logged 4 ms earlier |
| new authorized read after the frame | +1 | **0** |
| status node after the frame | `…-SUBMITTED` | **`…-DRAFT`**, unchanged |
| gate state | n/a | `gateArmed: true` |

Two things follow, and both are the point:

* the DOM move of §7 is **caused by the frame**: the same session, the same route, the same server
  state — deafen the app and the screen stops moving. The assertion is falsifiable, not decorative.
* the socket really is the app's own channel: the identical payload arrived at a page whose
  application never saw it, so nothing else (a poll, a re-render, a dev-server push) can be credited
  with the move in §7.

The first design of this arm stubbed `window.WebSocket` **before** the app loaded; the page then
never rendered its status node at all, so the test could not distinguish "deaf" from "broken" and was
rejected. Replacing the stub with a real socket plus a recording gate fixed that: the RED page is a
fully working page in every respect except one.

---

## 9. Step 4 — the approver approves, the requester learns it from the socket

The second act is again a **UI click**, this time on the approve control of the approver's own page
(the page that received §7's frame, not a fresh one).

**On the approver's page** (the actor):

```
production-bom-status-APPROVED
frames for this request by this page: 0        ← the actor gets nothing for its own act
frames for this request before that act:  1    ← and it did receive the SUBMITTED one earlier
```

**On the requester's page**, whose socket received:

```json
{"event":"request.status_changed",
 "data":{"id":"76777513-b1d9-4d44-aed7-b610dcffa917","kind":"bom-change","status":"APPROVED"}}
```

| Signal | Value |
| --- | --- |
| frame received | `request.status_changed`, id = this request, status `APPROVED` |
| **new authorized read** | `+2` total for this request on that page |
| **DOM** | status node `production-bom-status-APPROVED`; «تایید شده — تایید» |
| **no reload** | in-page sentinel still `1` |

The requester is **not** the approver's page and did not act, so this frame is a genuine cross-user
delivery, symmetric with §7 in the opposite direction.

---

## 10. What the server persisted (re-read from the API after the run)

```
GET /api/v1/production/bom-change-requests/76777513-…  → 200
  status            APPROVED
  managerOpinion    APPROVED
  decidedByUserId   super-admin-user
  submittedAt       2026-10-27T06:27:01.767Z
  decidedAt         2026-10-27T06:27:02.226Z
  items             1 row   bomItemId ae01d144-…   drawingCoefficientDelta 3
```

So the browser-visible chain of §7/§9 and the database agree, and the decision carries the identity
of the person who made it — the frame is a notification about a state the server really holds, not a
UI-only illusion.

---

## 11. Who does **not** get the frame: the unauthorized third party

A realtime channel that publishes too widely passes every "did the right person see it" test, so the
run also watches a user who must **never** be told about this request: an `EMPLOYEE` (7 permissions,
none of them `production.*`), signed in in its own context, sitting on `/` with **its own open
socket** and its own frame recorder.

| Signal | Value |
| --- | --- |
| frames about this request at that user's socket | **0** |
| frames overall at that socket | 25 — so the socket was live and the recorder works |
| request marker in that page's DOM | absent |
| that user's session | signed in, landed on `/` |

The 25 unrelated frames are what make the zero meaningful: a silent socket would have produced the
same "0".

---

## 12. Automated regression

The browser run is the evidence for the live chain; the suites below are what keeps it true after the
next edit. Both work in the repositories' existing commands (`npm test`/`jest`, no new config):

```
cd apps/api
node --experimental-vm-modules ..\..\node_modules\jest\bin\jest.js --runInBand src/modules/production/bom-change
  PASS  bom-change.spec.ts
  PASS  bom-change-fanout.spec.ts          ← the audience rules this phase exercised
  Test Suites: 6 passed, 6 total
  Tests:       108 passed, 108 total
  Time:        19.309 s

cd apps/web
node ..\..\node_modules\jest\bin\jest.js --runInBand src/components/production src/lib/__tests__/production-change-api.spec.ts
  PASS  production-realtime.spec.tsx       ← the consumer of the frames above
  Test Suites: 9 passed, 9 total
  Tests:       95 passed, 95 total
  Time:        22.899 s
```

Lint on the one new file, under the web workspace's own config
(`apps/web/eslint.config.mjs`): `eslint production-bom-change-live-e2e.mjs` → **clean**.

The `bom-change` suite covers exactly what this phase put on the wire — who is in the audience
(requester, approver, and nobody else), which event name and which payload the audience receives, and
that the actor is excluded. It passes **without** any change to the fan-out code, which is the shape
this phase wanted: the live run did not have to bend the product to go green.

---

## 13. Cleanup, and the exact residue

`try/finally` on every run: even a crashed attempt deletes its own fixtures, and the preflight (§2.5)
re-reads the identity and baseline before creating anything.

Deleted by the GREEN run's own `finally` (counted, not assumed):

```
BomChangeRequestItem  1 row   (76777513-…)
BomChangeRequest      1 row   (76777513-…)
User                  2 rows  (p72req-…, p72ctl-…), plus their UserRole/Role rows' links
```

Counts after the run, against the baseline taken before the first write:

| Table | Baseline | After | |
| --- | --- | --- | --- |
| `User` | 7 | 7 | ✔ back to baseline |
| `UserRole` | 6 | 6 | ✔ back to baseline |
| `BomChangeRequest` | 1 | 1 | ✔ the pre-existing `13c9c6fd-…` DRAFT, untouched |
| `BomChangeRequestItem` | 0 | 0 | ✔ |
| leftover `p72*` fixtures | — | 0 | ✔ |

### 13.1 Deliberately **not** deleted, with the reason

**`core_db."AuditLog"` — 8 rows for this phase's requests (append-only).** The three requests this
phase created left exactly the rows its actions earned, re-read at 06:42Z. The rest of the table's
`production.bom.change` rows are older and untouched: five for the pre-existing `13c9c6fd-…`
(2026-10-16 — `create`, `add_item`, `remove_item` ×2, which is how that request ended up with zero
items and became §3's blocker) and one `create` for `9d2284e5-…` (2026-10-26 21:03).

Per-action breakdown for the three requests this phase created:

| request | `create` | `add_item` | `approve` | `submit` |
| --- | --- | --- | --- | --- |
| `9481eb7d-…` (attempt 1, 06:13) | ✔ | ✔ | — | **✗** |
| `429c7dc3-…` (attempt 2, 06:23) | ✔ | ✔ | ✔ | **✗** |
| `76777513-…` (the GREEN run) | ✔ | ✔ | ✔ | **✗** |

`success = true` on all 8; `resourceType = production.bom.change`, `resourceId` = the request. There
are also 20 `login` rows from the same window (the fixtures' sign-ins) — not this phase's subject. The
audit trail is append-only and is the record of the work; deleting rows from it to "tidy up" would
destroy the evidence that the run happened. The `userId` on the business rows is the requester
fixture, which no longer exists — the ordinary fate of an audit row, needing no repair.

### 13.1.1 The `submit` event is the one that did not land — stated as fact, not as cause

The `submit` outbox rows are in **`production_db."AuditOutbox"`** (each owner context has its own
outbox; the trailing "no rows" verdict in §13 is about `core_db`). Re-read at 06:42Z, **two rows
exist and they are the only two** (`count(*) = 2`):

| `audit_id` | action | `attempts` | `next_at` | `created_at` |
| --- | --- | --- | --- | --- |
| `bd62be19-…` (request `429c7dc3-…`) | `submit` | 6 | 06:45:19Z | 06:24:04Z |
| `5632115a-…` (request `76777513-…`) | `submit` | 5 | 06:42:12Z — **due now** | 06:27:01Z |

Both payloads are complete and well-formed for `production.bom.change`: `action`, `actorId`,
`resourceId` = the request, `oldValue {status: DRAFT}`, `newValue {status: SUBMITTED,
approverUserId}`, `changedFields`, `correlationId`, `tenantId`.

The three facts, each verified this session:

1. **no `AuditLog` row exists for either `auditId`** — `SELECT count(*) … WHERE "auditId" IN (…)` → **0**;
2. **no `AuditDispatch` row exists for either `auditId`** → **0**, so the idempotency/queue table does
   not explain the failure;
3. the rows are **still being retried** (`next_at` minutes away, not the 24-hour park value), so the
   relay is alive and this is an ongoing delivery failure, not a dead end.

A re-read four minutes later (06:46:35Z) makes point 3 concrete rather than inferred: **both counters
advanced by one** (`5 → 6` and `6 → 7`) on schedule, and the `AuditLog` count for those two `auditId`s
was still **0**. The relay claims each row, dispatches, fails, and reschedules — every attempt since
06:24Z.

That the other eight events are *gone* from the outbox while their `AuditLog` rows are present is
consistent with the relay's documented contract: the **only** delete path is a `recorded`/`duplicate`
verdict (`production-audit-outbox-relay.service.ts:134–137`, and `:201` — "nothing deletes a row
except a `recorded`/`duplicate` verdict"), and a failure reschedules with linear backoff capped at
5 minutes, never deleting.

**What is NOT claimed here: the cause.** Both remaining failure modes — a platform `rejected` verdict
(`stage: 'relay.rejected'`) and a thrown exception (`'…failed — rescheduling with backoff'`) — produce
this exact DB shape, and the distinguishing evidence is the relay's own log line, which goes to the
dev API's stdout. That stdout was not redirected to a file in this environment, so the verdict was not
recoverable. This phase changed no source file, so nothing here is a regression of the change in §5–§9.

**The one probe that settles it** (for the next phase, ~2 minutes of work): restart the dev API with
its output redirected, then grep that log for the two `auditId`s — `relay.rejected` names a
deterministic contract/validation refusal (an audit fix), while the catch path names the thrown error.
Nothing was deleted from that queue: an event that has not been delivered must stay retryable.

### 13.2 Fixtures that were **left alone on purpose**

* the five pre-existing `*@aria.test` accounts in the dev database (evidence of earlier harnesses,
  not this run's rows);
* `BomChangeRequest 13c9c6fd-…` (the user's data, `DRAFT`), its approver `approver-user-1`, and the
  four `BomHeader` rows with their `BomItem`s — including the one this phase used;
* the whole `aria-erp-*` production stack: never touched.

---

## 14. What changed, and the exact Git state

**No product source file was modified.** The change this phase verified was already in the tree; the
artifacts this session added are the harness, its evidence, and this report:

| path | kind |
| --- | --- |
| `apps/web/production-bom-change-live-e2e.mjs` | the live harness (new, untracked) |
| `apps/web/p72-live-p72-*.json` (5 files) | evidence: run, frames, reads, DOM transitions, final state |
| `docs/reports/PHASE-7.2-BOM-CHANGE-LIVE-E2E.md` | this report |

Git, re-read at the end of the session:

```
HEAD        6ebdb4cab95fe757caa791705449156e3ca13481   (unchanged)
branch      ui-redesign, no upstream — nothing was pushed
staged      0 files
stashes     0
tracked modifications: 250 — all pre-date this session (the repo's working set)
```

The 250 tracked modifications are the repository's pre-existing working state, not this phase's output
(`git diff --name-only` contains no file this session opened for writing).

Scratch files used along the way (SQL scaffolds under `%TEMP%`, test/build logs) live outside the
repository and are not part of the change; `git status` lists no scratch file inside the worktree.

### 14.1 Type-check of the workspace, re-run at the end

Both apps were type-checked with their own `tsc` after the report was written:

```
apps/web  node ../../node_modules/typescript/bin/tsc --noEmit            → no output (0 diagnostics)
apps/api  node ../../node_modules/typescript/bin/tsc -p tsconfig.json --noEmit  → no output (0 diagnostics)
```

The harness is `.mjs` and is deliberately outside both `tsconfig` graphs: it is a browser-driving
script, exercising the product through its HTTP and WebSocket surfaces only, so it can neither import
nor mask application types.

---

## 15. What this run does and does not prove

**Proved (live, in a real browser, against the dev stack):**

* a `DRAFT` → `SUBMITTED` transition performed **through the UI** publishes a `request.status_changed`
  frame to the approver's own socket, and that frame alone moves the approver's DOM — re-verified by
  the falsification page, where the identical frame arrives and nothing moves (§8);
* a `SUBMITTED` → `APPROVED` decision publishes the symmetric frame to the requester (§9), with the
  server's persisted row agreeing with the DOM (§10);
* the actor of an action receives **no** frame for its own action (§7, §9);
* a user without `production.*` receives **no** frame about this request, on a socket that is provably
  alive (25 unrelated frames) (§11);
* the audience rules survive cleanup: the run deleted its own rows and the baseline was restored (§13).

**Limits, stated plainly:**

* **one tenant (`tenant-test-1`), one request, one item, one round-trip per direction.** This is a
  chain proof, not a load or multi-tenant proof; the tenant-boundary half of the audience rule is the
  suite's subject (§12), not this run's;
* **reconnection is not exercised** — no socket was dropped and re-established mid-flow, so recovery
  after a disconnect is unproven here;
* **the automated suites are the durable guard, not this run.** The live run needs a dev stack, a
  browser and a TOTP-free login path; CI has the 108 + 95 tests instead. The two are complementary by
  design: the live run proves the wiring is real, the suite keeps it real.

**Two measurement problems that cost real time, recorded so the next phase does not repeat them:**

1. **A dev-server compile steals the CDP session.** Asserting a DOM state while webpack is finishing a
   hot compile yields a false red (the node exists but is not yet painted). The harness now waits for
   the marker's *stable* presence before reading, and re-reads after the frame instead of trusting a
   pre-frame snapshot.
2. **`nest --watch` restarted the API mid-run** (one `fetch failed` during a setup read, which is why
   the harness retries its reads up to 3×). Any live assertion about an *absence* must therefore be
   bounded in time and re-confirmed after a retry, or a restart reads as product behaviour — this is
   exactly the trap §11's 25-frame control is designed to avoid.

---

## 16. Open items handed off

| # | item | owner evidence |
| --- | --- | --- |
| 1 | **`submit` audit event never reaches `core_db."AuditLog"`** — 2 rows retrying in `production_db."AuditOutbox"` with no `AuditDispatch` row; cause not claimed (§13.1.1). Settle by redirecting the dev API's stdout and grepping the two `auditId`s for `stage: 'relay.rejected'` vs the catch path. | this session |
| 2 | Phase 7.1 leftovers, unchanged: leave/mission LIVE E2E never run; `apps/api/src/modules/hr/hr-api.ts:1461` env violation; 2 provider eslint errors; `hr.module.ts` import-order guard. | Phase 7.1 report |
| 3 | The dev database's ~250 tracked modifications and the untracked artifacts — untouched by this phase; a commit/push decision is the repository owner's. | `git status` (§14) |

Nothing in this report depends on item 1: the evidence for the chain in §5–§11 is the frames, the reads
and the DOM, all of which were captured live and independently of the audit trail.
