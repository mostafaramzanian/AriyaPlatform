# PHASE 7.18A — Realtime operational readiness (read-only review)

**Observation instant of every "as of" claim below:** `2026-10-27T20:57:16Z` (00:27:16 `+03:30` local).
**Workspace:** `E:\Ariya-Dev` · **branch:** `ui-redesign` · **HEAD:** `6ebdb4cab95fe757caa791705449156e3ca13481` (unchanged).
**Git state at that instant (read-only commands only):** `0` staged, `0` stashes, `265` modified/other entries, and `git status --porcelain` = **840 lines** — directly comparable to 7.16's `831`, the delta being the additive artifacts of 7.16.1–7.16.3. With `-uall` the untracked file count is `976` (the default mode collapses untracked directories to `575` entries; the two numbers are different *measurements*, not a disagreement with any earlier report).
**Environment of every fact cited:** Development only — one API process, in-process connection registry, dev tenant set as recorded in `PHASE-7.8-REALTIME-ACCEPTANCE-MATRIX.md:5`. **No production, capacity or platform-wide claim is made anywhere in this document.**
**Phase 7.15 non-interference:** the one-time collection schedule was read through the scheduler's *read-only* list operation and left untouched — `sched_80d2c221-1b6d-4da0-8f44-83a3fb59487a`, `enabled: true`, one-time, `nextRunAt 1793204100000` = `2026-10-28T16:15:00Z`, `mode: act`, `maxParallel: 1`. No create / update / pause / resume / run-now was performed, no relay was activated, and the nine events are named in this document **only** through published evidence (`PHASE-7.15-HISTORICAL-OUTBOX-OUTCOMES.md`, `PHASE-7.14-CONTROLLED-ACTOR-IDENTITY-ROLLOUT.md`) — no database was contacted at all.

## §0 — What this phase did, and what it deliberately did not do

| did | did not |
| --- | --- |
| Read the five named reports plus 7.11/7.12/7.15/7.16.1/7.16.2 where a fact was needed, and product source for the gateway, registry, provider, socket client, bootstrap, compose file, nginx blocks, pm2 config and both `ws`/`@nestjs/platform-ws` package metadata | Run **any** test — no jest, no e2e, no live harness, no browser run (7.16 §5 and 7.16.2 §1 already closed the automated gaps this phase would otherwise have had to re-derive) |
| Derive the topology from configuration files, and the multi-instance failure modes from source, with line references | Start, stop, restart, reload or reconfigure any service; no `pm2`, no `docker`, no `nest`, no dev server, no relay activation |
| Re-use existing measurements (7.13's writer latencies, the `p76` frame→refetch samples, the spec inventories) rather than produce new ones | Modify source, schema, migrations, database rows, users, permissions, `.env*`, or runtime configuration; run a migration or `prisma:generate` |
| Read the 7.15 schedule through a read-only list, and check the git state with read-only commands | Interfere with the scheduled Phase 7.15 collection, reschedule/replay/acknowledge any of its nine events, or read them from any database |
| Prepare the Phase 7.17 plan from the approved 7.11/7.12 design | Modify audit-consumer code, begin any migration, or start 7.17 |
| Write **exactly one** file — this report | Stage, commit, push, stash, reset or checkout anything; expose any secret or token |

## §1 — Reference base (what was read, and what was *not* re-derived)

Read first, per the brief: `PHASE-7.8-REALTIME-ACCEPTANCE-MATRIX.md` (64 lines), `PHASE-7.13-ACTOR-IDENTITY-PERFORMANCE.md` (595), `PHASE-7.16-REALTIME-ACCEPTANCE-CLOSURE.md` (353), `PHASE-7.16.2-REALTIME-CONSUMER-TEST-CLOSURE.md` (270), `PHASE-7.16.3-NOTIFICATION-BELL-REFRESH.md` (318). Extended only where a readiness statement would otherwise have been asserted from memory: `PHASE-7.16.1-NOTIFICATIONS-REALTIME-FIX.md` (the row-8 source fix), `PHASE-7.15-HISTORICAL-OUTBOX-OUTCOMES.md` (the schedule and the nine), `PHASE-7.11-AUDIT-FAILURE-CONTRACT-DESIGN.md` §8/§9 (the staged plan and its acceptance tests), `PHASE-7.12-AUDIT-S1-IMPLEMENTATION.md` (what S1 actually shipped and the step it deliberately held).

**Not re-derived, on purpose:** the acceptance matrix itself (7.16 reconciled it and left 7.8 byte-unchanged), the audit-plane forensics (7.7/7.11/7.12), the 7.13 performance method and numbers, and the 7.16.3 bell fix. This document is a **delta layer** over those, not a re-run of them.

## §2 — Current topology, as configured (facts with references)

### 2.1 One process, one HTTP server, one gateway

There is exactly **one** WebSocket gateway in the API: `@WebSocketGateway({ path: '/ws/messaging' })` at `apps\api\src\messaging\messaging.gateway.ts:58`. A search for `@WebSocketGateway` across `apps\api\src` returns that single declaration (the only other hit is a *lint pattern* inside `modules\hr\hr-application-boundaries.spec.ts:348`). There is no SSE domain endpoint in the API either — the one "live refresh" that is not this socket is the marketing blog's `revalidateBlog` fetch path, which 7.8 already excluded from the realtime matrix (`PHASE-7.8-REALTIME-ACCEPTANCE-MATRIX.md:43`).

The transport is `@nestjs/platform-ws` (raw RFC 6455), registered explicitly:

* combined runtime — `apps\api\src\main.ts:79` `app.useWebSocketAdapter(new WsAdapter(app) …)`, prefix `api/v1` at `:74` (WebSocket paths are **not** prefixed, so the path stays `/ws/messaging`), `listen` at `:85` on `PORT` (default 3001, `:84`);
* core-only runtime — `apps\api\src\core-main.ts:75-90`, same adapter, `CORE_PORT || PORT` (`:94`).

Both bootstraps are single-process by construction: **no `cluster` usage exists anywhere in `apps\api\src`** (checked for `from 'cluster'`, `require('cluster')`, `reusePort`) and neither bootstrap forks.

The adapter is constructed with **no options**, and the gateway declares only a path. Therefore the underlying `ws@8.22.0` defaults are what the process actually runs with: `maxPayload 100 * 1024 * 1024` (`node_modules\ws\lib\websocket-server.js:74`), `clientTracking: true` (`:78`), no `pingInterval`, and `perMessageDeflate` off unless explicitly enabled (`:134` enables it only on `=== true`). **The application defines no heartbeat in either direction** — a repository-wide search over `apps\api\src` and `apps\web\src` for `ping(`/`'pong'`/`heartbeat`/`isAlive` finds only unrelated matches (Redis `ping` in `health\infrastructure-health.probe.ts:92`, module-platform heartbeats, `setInterval` ticks in the reminder/audit/automation services). This matters for §4/§9: an idle socket's lifetime is decided by the TCP stack, any intermediary and the client's own reconnect loop — not by the application.

### 2.2 The Development runtime is single-instance by configuration

* `pm2.dev.config.js:9-23` — `ariya-api`: `exec_mode: 'fork'`, **`instances: 1`**, `watch: false`, `max_restarts: 10`, `min_uptime: '10s'`. `ariya-web` is the same shape (`:24-38`). The dev script is `scripts\run-api-dev.cjs` → `nest start --watch`, so a file change restarts the one process and **drops every socket**.
* Ports: dev web `13000`, dev api `13001` (`PHASE-7.8-REALTIME-ACCEPTANCE-MATRIX.md:5`) — the dev stack is *not* the compose stack, and it is not behind nginx.
* `apps\api\package.json` — `dev`/`start` = `nest start` (combined runtime, `main.ts`), `start:prod` = `node dist/main`.

### 2.3 The container runtime is also single-instance by configuration

`docker-compose.yml`:

| fact | line |
| --- | --- |
| `api` service, built from `infrastructure/docker/Dockerfile.backend` | `:134-137` |
| fixed `container_name: aria-erp-api` (a name cannot be replicated) | `:138` |
| `command: … exec node dist/main.js` — the **combined** runtime is the authoritative entry point | `:394-404` |
| readiness healthcheck `/api/v1/ready` | `:386-393`, `:389` |
| published port `3001:3001` | `:356-357` |
| infrastructure services present: `postgres`, `redis`, `rabbitmq`, `minio`, `mailpit`, `nginx`, `e2e-dbproxy` | `:4/53/69/89/117/437/468` |
| `web` service · `nginx` service | `:406-435` · `:437-466` |

* **No `deploy:`, `replicas:` or `scale:` key appears anywhere in the compose file** (a targeted search returns none), and there is no other orchestration in the repository: `.github\workflows\ci.yml` is the only workflow and contains **no deploy job**; there is no Kubernetes, Helm, Terraform, Nomad or Ansible artifact (`PHASE_49M-1_CLOSURE.md:10,101-103,723` recorded the same finding for the platform's own scope).
* The edge routes to exactly **one** upstream server per name and defines **no** sticky routing: `infrastructure\nginx\conf.d\api.conf:1-4` (`upstream api { server api:3001; }`) and `frontend.conf:1-4` (`upstream web { server web:3000; }`) — no `ip_hash`, no `least_conn`, no consistent hash.
* The socket has its own edge route with upgrade headers and generous timeouts on **both** server blocks: `api.conf:64-76` and `frontend.conf:41-55`, both with `proxy_read_timeout 3600s` / `proxy_send_timeout 3600s`. Behind this edge an idle socket is cut at **1 hour**, and the client's backoff loop re-establishes it (§5).

### 2.4 What the repository does **not** establish

The brief is explicit that the Development topology must not be assumed to be the intended final deployment. It cannot be established from this repository:

| question | status | why |
| --- | --- | --- |
| Is the final deployment single-instance or multi-instance? | **UNDECIDED** | every configured shape is single-instance (§2.2/§2.3), but nothing in the tree *decides* it: no orchestrator, no deploy job, no ADR naming a target replica count |
| Combined runtime, or the split core/cms/core-only images? | **UNDECIDED** | `infrastructure\docker\Dockerfile.core`/`Dockerfile.cms`/`Dockerfile.runtime` exist; compose pins the combined one; which is deployed where is not stated |
| Does the edge terminate TLS for `wss` in the target? | **UNDECIDED** | the nginx blocks listen on `:80` only, while the client derives `wss:` from the configured API origin (`apps\web\src\lib\messaging-socket.ts:67-72`) |
| Expected concurrent sockets / tenants per deployment? | **UNKNOWN** | no capacity document exists and no such measurement exists (§4) |

## §3 — The in-process registry, and the exact event-delivery limitation

### 3.1 What the registry is (source, not inference)

`apps\api\src\messaging\connection-registry.ts`:

* `:37` `publishToUsers(userIds, event, payload): number` — "*Returns the number of frames actually written.*"
* `:43` `class InProcessConnectionRegistry`, `:53` `private readonly connections = new Map<string, Map<string, RegisteredConnection>>()` — **the entire presence and delivery state of the platform is this one process-local Map** (per user, per connection, so multiple tabs/devices are handled).
* `:55-76` `register` / `unregister` (the outer entry is deleted when the last connection goes, so the structure cannot grow unbounded across reconnect churn).
* `:78-90` `isOnline` / `onlineAmong`; `:92-131` `publishToUsers`, which serialises the frame **once** (`:96`), de-duplicates the audience with a `Set` (`:105`), reaps sockets that closed without firing their handler (`:110-114`), and never lets a failed write become fatal (`:119-124`).
* `:4-16` the design note: replacing this class with a multi-node adapter "changes ONLY this file's implementation class — no service, controller or gateway rewrite", and a dropped fan-out "degrades to a client that re-reads over HTTP — never to lost data".

The binding is a **`@Global()` module with one provider** — `apps\api\src\messaging\connection-registry.module.ts:14-18` — whose docstring states the consequence in one sentence: *"a second instance would report users offline while their socket is held by the first."* `messaging.module.ts:20-22` repeats it for the messaging plane. Structurally this is the correct shape for the current design and the wrong shape for more than one instance.

### 3.2 The exact limitation with two or more API instances

A socket exists only in the registry of the process that accepted its handshake (`messaging.gateway.ts:163-169`). Therefore:

| # | failure | mechanism (exact) | what an operator sees |
| --- | --- | --- | --- |
| **A** | **Silent non-delivery of every event to users held by another instance** | a producer request handled by instance *B* calls `registry.publishToUsers(...)` on *B*'s Map; a user whose socket is registered in *A* is simply absent from it. Frames written = 0. | **Nothing.** The return value is ignored at **all 20 producer call sites** (§3.3): no counter, no warn log, no metric. The client stays stale until the next event addressed to it, its own reconnect resync, or a manual navigation. |
| **B** | **Presence becomes a per-instance fact — with a write side effect** | `messaging.service.ts:810` (`presenceFor`) answers `offline` for any member whose socket lives on the other instance. Worse, `messaging.service.ts:690` uses `!this.registry.isOnline(memberId)` to decide **who gets a durable notification row** for a new message → a user who is online on the other instance is treated as offline and receives a notification for a message that also arrived live. | wrong presence chips, notification rows for online users, and (at `messaging.gateway.ts:187-188`) a `presence.changed offline` announced by an instance that never held the user's socket. |
| **C** | **Live chat frames are lost the same way** | `messaging.service.ts:678` (`message.created`) and `:684` (`conversation.updated`) fan out through the same registry. The client's HTTP recovery (`apps\web\src\lib\messaging-socket.ts:315-332`) only runs **on reconnect** and only for conversations that already have an anchor — a live, connected UI can therefore show a stale conversation with no error at all. | a chat that "just doesn't update" for some users on some requests. |
| **D** | **What still holds, and why this is staleness — not data loss** | Postgres is authoritative and every frame is a *hint*: `notification.service.ts:240-264` commits first and publishes after; every consumer re-reads through its own authorized HTTP route; the provider re-syncs all channels on reconnect (`RealtimeProvider.tsx:209-215`). HTTP reads are instance-agnostic, so a multi-instance deployment degrades to *late* data, never wrong data. | the risk is an invisible UX defect plus an invisible presence defect, not corrupted state. |

Sticky sessions fix **A** only partially and nothing else: they do not repair **B**/`messaging.service.ts:690`, they fail differently when the edge re-pins after a restart, and this repository's nginx defines no affinity at all (§2.3).

### 3.3 Scale of the surface that would be affected (measured, as of this instant)

* **20 producer call sites in 13 files** call `registry.publishToUsers(...)`, and **none consumes the returned count**: `announcements\announcement.service.ts:201`, `notifications\notification.service.ts:257`, `modules\cms\cms-realtime.ts:47`, `modules\financial\check-request\check-request.service.ts:329`, `modules\hr\attendance\attendance.service.ts:551`, `modules\hr\leave\leave.service.ts:508`, `modules\hr\leave\leave-approval.service.ts:446`, `modules\hr\mission\mission.service.ts:589`, `modules\hr\mission\mission-approval.service.ts:445`, `modules\inventory\inventory-realtime.ts:43`, `modules\production\bom\bom.service.ts:676`, `modules\production\bom-change\bom-change.service.ts:841`, plus the eight messaging sites `messaging\messaging.service.ts:451,491,678,684,746,756,776,795`.
* **32 `useRealtimeVersion(...)` subscription sites in 30 source files** (none in specs): `notifications` 3 (`CoreNotificationBell.tsx:89`, `CoreDashboardWidgets.tsx:185`, `CoreNotificationsView.tsx:84`), `inbox` 19, `shared` 9 (7 inventory views + 2 admin blog views), `announcements` 1 (`CoreAnnouncements.tsx:184`), **`messaging` 0** — the channel is mapped at `RealtimeProvider.tsx:41,53,59` but has no production consumer (7.16 §4.2 recorded the same).
* Broker clients that exist in this process are **not** used by fan-out: `ioredis` appears only in `auth\services\session.service.ts:4` (type), `common\cache.service.ts:4`, `common\rate-limit.middleware.ts:3` (type), `common\redis.module.ts:2`, `health\infrastructure-health.probe.ts:2` (type) — sessions, cache, rate limiting, health. Redis and RabbitMQ containers exist in compose, but the messaging module imports none of them (`messaging.module.ts:1-10,30`). **The broker a multi-instance fan-out would need is absent by design, not broken.**

### 3.4 What multi-instance would require (costed; nothing here is implemented)

| option | change surface | what it buys | what it still needs |
| --- | --- | --- | --- |
| **X — shared fan-out adapter behind the existing port** | one new `ConnectionRegistryPort` implementation + its wiring in `connection-registry.module.ts` (the port was designed for exactly this, `connection-registry.ts:4-16`) | delivery **A** for every instance; presence **B** too, if `isOnline`/`onlineAmong` are backed by the shared store | a broker or Redis pub/sub turn-up, an instance-identity/heartbeat story, and a delivery metric (today the count is discarded) |
| **Y — sticky sessions at the edge only** | nginx `upstream` + `ip_hash`/cookie affinity | only hides **A**; **B** and the offline-notification decision (`messaging.service.ts:690`) stay wrong | it institutionalises a wrong presence model — **not recommended** |
| **Z — keep one instance per environment** | none | today's fully-evidenced behaviour (4 modules live-accepted on a single instance, 7.8 §2) | an availability story that does not use replicas (a restart drops all sockets — acceptable because resync is by re-read) |

### 3.5 The evidence gap, stated plainly

The only two-instance probe in the tree is `.tmp-two-instance-probe.ps1:1-3` — "*TWO-INSTANCE relay validation … the single-flight claim must let exactly ONE of them deliver the event*" — i.e. it probes the **audit relay's single-flight claim** (a different plane), exactly as 7.16 §6 already noted. **There is no multi-instance realtime evidence of any class in this repository**: no test, no artifact, no measurement. Everything in §3.2 is derived from source and is labelled as such.

## §4 — Measurements: what already exists, and what is still missing

### 4.1 Measurements that exist and may be cited (re-used, not produced here)

| what | where | what it actually measures | what it does **not** measure |
| --- | --- | --- | --- |
| **frame → refetch-start**: `24 ms`, `30 ms`, `32 ms` | `apps\web\p76-live-p76-1793107484266.json` (`refetch.startedAfterTheFrameMs`, the `LIVE E2E PASS` run), `…7360256.json` (pass), `…7138829.red-harness-filter-bug.json` (the run 7.8 §2 names as a harness bug) | the gap between the socket frame's arrival stamp and the *start* of the consumer's next authorized read, **n = 3**, one workstation, dev stack, one event type (`request.status_changed` on attendance) | paint/render time, server publish → socket write, any other event type, any load, any percentile. A three-sample spread of 24–32 ms is a *floor observation*, not a latency claim. |
| the acceptance chain itself | same artifacts: `frame.at = 1793107511900` and the gated tab's `frameRecordedAtSocket.at` are the **same millisecond**; `checks[]` holds receive / exclusion (`gated`, `actorSocket`) / `noReload` (`sameDocumentBootAt`, `navigationsAfterThePunch: 0`) / meaningful change (`STEP 6` row `E-1002` on a previously empty screen, `readsTotal: 2`) | a live browser received, re-read and repainted without a document reload — the E1 class 7.16 defined | any capacity number |
| consumer-leg suites (E3) — current counts read now | `<comp>.realtime.spec.tsx`: `CoreNotificationBell` 6, `CoreNotificationsView` 6, `CheckRequestListView` 6, `BlogListView` 5, `InventoryStockView` 4, `production-realtime` 4, `HrPersonnelTrafficReportView` 4, `BlogEditForm` 2, `CoreAnnouncements` 1, `RealtimeProvider` 8; plus `hr-realtime` 18 and `messaging-socket` 43 | version → effect → fetch → repaint against the **real** provider in jsdom, and (where the case exists) that no read happens without permission | the transport; nothing about real sockets |
| publisher/audience units (E4) — current counts read now | `messaging.gateway.spec.ts` 47, `connection-registry.spec.ts` 25, `notification.service.spec.ts` 29, `announcement.service.spec.ts` 17, `attendance-fanout.spec.ts` 12, `check-request-fanout.spec.ts` 10, `inventory-realtime.spec.ts` 5 | who is published to, handshake refusals, throttle, "no credential in the ready frame" | that any browser received anything, and (still, see §6) the two core-plane socket publishes themselves |
| 7.13's writer numbers — `4.301–4.623 ms` p50, `2 statements/call` on the success path | `apps\api\p713-harness\perf.ts` results in `PHASE-7.13-ACTOR-IDENTITY-PERFORMANCE.md` §3.2 (isolated cluster) | the **audit writer** (`PlatformAuditService.record`, planes A/B) under 300 samples × 4 runs | **anything about realtime.** This is a different plane and must never be quoted as socket performance; 7.13 itself lists "HTTP-level latency" and "multi-node" as out of scope (§3.4/§8) |

**Also true, and worth stating because it is frequently mistaken for evidence:** the nine `.tmp-rt6*.cjs` scripts in the repository root are **E2** — they left no artifact, no run id and no verdict (7.16 §4 item 10), so they cannot support any readiness statement.

### 4.2 Measurements that are missing (each one named with the decision it blocks)

| # | missing measurement | why it is needed | smallest credible form |
| --- | --- | --- | --- |
| **M1** | a fan-out latency **distribution** (publish → socket write → consumer re-read start → paint) at n ≥ 100 for the event types in use | the only number today is n = 3 of one event type (§4.1). A readiness decision about "is this fast enough" has no basis yet. | extend the `p76` recipe: one in-page recorder, 100 frames of one event type, report p50/p95/max and the read count per frame |
| **M2** | connections per instance before degradation, and RSS growth per connection over churn | the registry is one Map with no cap (§3.1) and no measurement of what a realistic socket count costs | a dev-only soak: N authenticated sockets (e.g. 200), 500 connect/disconnect cycles, sample `process.memoryUsage().rss` and `publishToUsers` duration; report the curve, not a capacity claim |
| **M3** | idle-socket lifetime, i.e. **who closes an idle connection and when** | there is **no application heartbeat** (§2.1), and only the nginx deployments have the `3600s` read timeout (§2.3). Nobody has observed this end-to-end. | one socket, one browser tab, 2 h: record close code/initiator per side (browser, API, edge, OS) — this is the input to a "do we need a heartbeat?" decision |
| **M4** | actual multi-instance behaviour (delivery gap, presence gap, offline-notification side effect) | §3.2 is a source derivation; if the deployment ever becomes multi-instance this must be observed before it ships | a two-instance dev probe for **fan-out** (the existing `.tmp-two-instance-probe.ps1` cannot be reused — §3.5) |
| **M5** | the two core-plane publisher assertions (`notification.created`, `announcement.published`) | the two publishers that produce the bell/toast path are the **only** producers with no test at all, and the literals exist nowhere in any spec (`notification.service.ts:257`, `announcement.service.ts:201` are the only two occurrences in `apps\api\src`) | exactly as 7.16.2 §1.1 recorded: one assertion each in `notification.service.spec.ts` / `announcement.service.spec.ts` — requires a phase allowed to edit `apps\api\src` |

Additional known-unknowns that no measurement would settle, only a decision: the target topology (§2.4), the target `wss` termination, cross-tenant isolation at the socket (unit/structurally argued via audience construction, never probed live), and the reconnect-storm shape after an API restart (no jitter — §5).

## §5 — Review of reconnect/resync, dedupe, authorization filtering and event-driven refetch

Read from source and existing tests. **No test was re-run** — every "proven" in this section is a reference to evidence that already exists, with the class named.

### 5.1 Reconnect and resync

| property | mechanism (source) | existing evidence | gap |
| --- | --- | --- | --- |
| reconnect loop, page-wide | `RealtimeProvider.tsx:243-251` — `delay = min(1000 · 2^attempts, 30 000)`; `:226-239` on close: `4401` → refresh the token once, then schedule; any other code → schedule; `:192-203` the token is refreshed *before* opening when stale/expired | E3 `RealtimeProvider.spec.tsx` (8 cases) and `messaging-socket.spec.ts` (`backoff cap 30 s`, `token refresh on 4401`) | **no jitter**: every tab on every machine computes the same delay series, so an API restart produces a synchronised retry wave (1 s, 2 s, 4 s …). Unmeasured (§4 M1/M2) and harmless in dev, but it is the one algorithmic weakness in the reconnect path. |
| resync after a gap | `RealtimeProvider.tsx:209-215` — on `open`, `attemptsRef` resets and **`bump(ALL_CHANNELS)`** bumps every channel once, so every subscribed view re-reads its own authorized endpoint. Postgres is the authority; frames are never replayed | E3 provider spec (channel semantics); the live `p76` run shows the sentinel/document-clock survival | the resync is **unconditional and total**: a reconnect costs one read per subscribed component (19 `inbox` sites, 9 `shared`, 3 `notifications`) regardless of what changed. Correct by design; costs unmeasured. |
| resync inside chat | `messaging-socket.ts:344-356` backoff, `:315-332` `recover()` = `listMessages({ after: anchor })` per anchored conversation, oldest-first, and a failed recovery deliberately leaves the anchor intact so the next reconnect retries the same gap | E3 `messaging-socket.spec.ts` (43 cases incl. re-subscribe on reconnect and offline-gap re-read) | recovery needs a prior anchor (`:316-317`), so a conversation first opened while offline is only caught up by the normal page load; and (per §3.2-C) a *connected* client whose frames were fan-failed has no recovery path at all. |
| server-side lifecycle | `messaging.gateway.ts:163-169` register on accept, `:178-190` unregister on disconnect with "announce offline only when the **last** socket is gone" (`:187-188`) | E4 `messaging.gateway.spec.ts` (47 cases), `connection-registry.spec.ts` (25) | no server-side "you missed N frames" signal exists, by design — resync is a re-read, which is the correct choice for a hint-based transport. |

### 5.2 Deduplication

| property | mechanism (source) | existing evidence | gap |
| --- | --- | --- | --- |
| replay key | `RealtimeProvider.tsx:100-108` — `event : payload.id [: kind] [: status]`; frames whose payload has no string `id` are **not** deduped (`:101`) | E3 `RealtimeProvider.spec.tsx` (replay-key semantics), `HrPersonnelTrafficReportView.realtime.spec.tsx` (replay-dedupe case) | — |
| window | `:162-174` — 60 s, **real** expiry (timestamp read, sweep on arrival), so a legitimate *later* repeat of the same transition is delivered rather than swallowed; the rationale for including the transition in the key is documented at `:80-98` (one row legitimately changes twice) | same spec file, including "the 60 s expiry" case | the map is **per browser tab** (in-memory `useRef`), so nothing is shared across tabs/windows; and the interaction of dedupe with a **reconnect-triggered `bump(ALL_CHANNELS)`** (which bypasses `handleEvent` entirely) is not covered by any test — a resync is a re-read, so this is benign, but it is uncovered. |
| write-side idempotency | messaging sends carry `clientMessageId` and the service is idempotent (7.16 §3.1 E3 row, `messaging-socket.spec.ts` "dedupe by `clientMessageId`") | E3 + E4 | — |

### 5.3 Authorization filtering

| property | mechanism (source) | existing evidence | gap |
| --- | --- | --- | --- |
| identity is never taken from the client | `messaging.gateway.ts:365-386` (`message.send` uses `state.userId`, never the payload), `:396-410` (`message.read`), `:50-56` the socket's own `SocketState` | E4 `messaging.gateway.spec.ts` incl. "subscribe-as-authorization-probe" and "never puts the tenant or any credential field in the ready frame" | — |
| handshake authorization | `:113-150` — token from `?token=`, verified by the **same** `TokenVerifier` the HTTP guard chain uses (`:122`); asymmetric claims are the authority with **no** Core read (`:128-131`); legacy tokens re-check `tokenVersion`/status against the database (`:133-143`); anything unverifiable closes with **`4401`** (`:44`, `:97-104`) | E4 `messaging.gateway.spec.ts` (4401 refusals), E3 `RealtimeProvider.spec.tsx` (client refreshes once on 4401) | a socket that is **already open** is not re-verified when the token expires or `tokenVersion` changes — revocation is enforced at handshake time (and on reconnect), not continuously. No test covers "the long-lived socket of a revoked user"; the only path that closes it is the browser's own reconnect, which then gets 4401. |
| audience construction (producer side) | every publish computes its audience server-side: `notification.service.ts:257` (`[user.id]`), `announcement.service.ts:201`, `check-request.service.ts:329` (approver-permission holders), `attendance.service.ts:551` (subject + manager-rule holders), `inventory-realtime.ts:43` (holders minus actor), `cms-realtime.ts:47`, `leave*.ts`, `mission*.ts`, `bom*.ts`, plus the messaging membership paths (`messaging.service.ts:451,491,678,684,746,756,776,795`) | E4 for every one of those except the two core-plane publishes (§6) | the frame itself is a **hint only**, so a frame that leaked would reveal at most an `{id, title}` pair; the authorization that matters is enforced at the subsequent read. That design is sound, and the read side is covered by the "refuses to turn a frame into a read without `<permission>`" cases in `hr-realtime.spec.tsx` and others. |
| presence scope | `messaging.service.ts:788-796` — presence is announced only to members of the user's own conversations, never tenant-wide | E4 (`messaging.gateway.spec.ts` + fanout specs) | no live evidence, and (per §3.2-B) the presence *answer* is instance-local. |

### 5.4 Event-driven refetch (the version idiom)

* Consumers subscribe with `useRealtimeVersion(channel)` (`RealtimeProvider.tsx:326-333`) and place the returned number in their fetch-effect dependencies; without a provider the hook returns `0` (`:330-333`), so tests and non-admin trees are unaffected. Current inventory: **32 sites / 30 files**, `notifications` 3 · `inbox` 19 · `shared` 9 · `announcements` 1 · `messaging` 0 (§3.3).
* Mapping is deliberately small and closed: unknown events touch nothing (`:56`, `:176`), and `request.created`/`approval.pending`/`reminder.created` are mapped while **only the first has a publisher** (`approval.pending`/`reminder.created` exist nowhere in `apps\api\src` — 7.16 §4 item 8).
* Toasts are limited to the two personally-relevant events (`:178-187`) and carry at most the title; `notification.created` deep-links to `/admin/notifications`, whose consumer was the 7.16.1 defect and is now fixed.
* Refetch cost is **per frame per subscribed component**, not per event: `notification.created` bumps `notifications` **and** `inbox`, so a user sitting on the notifications page issues 2 GETs per frame (list + unread count — recorded as residual risk in `PHASE-7.16.1-NOTIFICATIONS-REALTIME-FIX.md` §10), while a user elsewhere pays only what their mounted components subscribe to.
* **No polling of data exists anywhere in this path** (the only timers in `RealtimeProvider.tsx` are the reconnect delay and a 7-second toast dismissal at `:150`), so there is no idling cost when the socket is healthy — the mirror-image of that is that a **silently dropped frame is never detected** (§3.2-A).

## §6 — The remaining `NOT PROVEN` rows, and which of them need live browser evidence

The status vocabulary and the row numbers are 7.16's (`PHASE-7.16-REALTIME-ACCEPTANCE-CLOSURE.md` §3/§3.1). This phase **left the matrix byte-unchanged**; the "line today" column records what has changed *around* it since 7.16, read from the tree at this instant. **No live test was run in this phase**, and no row may be promoted by this document.

| 7.16 row | area | live class today | line today (this instant) | does it need live browser evidence? | smallest honest step |
| --- | --- | --- | --- | --- | --- |
| 5 | Financial check-request list | ✗ | E3 added by 7.16.2 (`CheckRequestListView.realtime.spec.tsx`, 6 cases) | **yes** — receive / exclusion / no-reload / meaningful change | one harness (requester + approver + unauthorized control), `p76` recipe |
| 6 | Inventory (7 views) | ✗ | E3 representative added by 7.16.2 (`InventoryStockView.realtime.spec.tsx`, 4 cases) | **yes**, but one representative run is enough (the seven share one pattern) | one harness (holder + control) |
| 7 | Core notifications (bell + dashboard widgets) | ✗ | E3 for the bell added by 7.16.2/7.16.3 (6 cases incl. the pinned exception); **the socket publish itself is still asserted by no spec** | **yes** — and the publisher assertion (M5) is a prerequisite for a meaningful live run | M5 first, then the bell observation in §10 |
| 8 | Notifications **page** | ✗ | the *product gap* was fixed by 7.16.1 (`CoreNotificationsView.tsx:84` now subscribes; spec 6 cases) | **yes** (unchanged row; the live class was always absent) | naturally covered by the same two-session run as row 7 |
| 9 | Noticeboard (`CoreAnnouncements`) | ✗ | unchanged (E3 1 case, E4 publisher) | **yes** — or record it as automation-only, explicitly | two-session harness; `GROUPS` recipients resolve to nobody by design, so the driver must use `USERS` |
| 10 | Admin blog edit/list | ✗ | E3 added by 7.16.2 for the **list** (`BlogListView.realtime.spec.tsx`, 5 cases); the edit-form half was already proven | **yes** | one harness (`blog.read` holder + control session) |
| 11 | HR leave (team / approvals / self) | ✗ | unchanged (E3 18 cases / 9 groups) | **yes** | one harness mirroring `phase74-mission-live-e2e.mjs`, plus one unauthorized control session |
| 12 | HR leave **organization** tab (`HrLeaveView`) | ✗ decision missing | unchanged — still 0 subscription references | **n/a** — a **product decision**, not a test | decide: subscribe (then one spec) or record the exception; the cheapest honest step is a spec asserting **no** read happens on a frame |
| 13 | Messaging (chat) | ✗ | unchanged (E3 43 + 24 cases, E4 47) | **yes** | one harness: two real logins in one conversation + a third unauthorized session |
| 14 | Dashboard widgets / home metrics (`inbox`) | ✗ | unchanged (no consumer spec) | **low value** — do not build a live harness | optionally one spec on `CoreHomeMetrics` |
| 15 | Marketing blog refresh | out of scope | unchanged (a different transport) | **no** | none |
| 16 | Attendance residual rules (`clockIn`→subject's own login, `clockOut`) | ✗ | unchanged | **yes** | one added `clockOut` step on the existing `p76` harness |
| 1–4 | HR attendance (register + subject), HR mission, production BOM change, commerce purchase | **E1** | unchanged | no — already `LIVE ACCEPTED` (dev conditions) | none |

**Two structural observations for whoever runs those live tests** (both from existing evidence, not new measurements): (i) every remaining live row needs **two authenticated sessions at minimum** (subject + control), which is exactly what the `p76` recipe already provides (patched `WebSocket`, in-page frame recorder, DOM marker, sentinel); (ii) rows 7/8 can share one run, and rows 5/6/10 each need their own — so the remaining live class is **four runs plus one added step**, not eleven.

## §7 — Recommendation: single-instance or multi-instance

**Recommendation: operate single-instance, and treat the multi-instance target as undecided.**

1. **Single instance is the only shape this repository currently supports and has evidence for.** The registry is process-local by construction (`connection-registry.ts:53`, `connection-registry.module.ts:14-18`); both configured topologies are single-instance (`pm2.dev.config.js:14` `instances: 1`; compose carries no `deploy`/`replicas`/`scale` and a fixed `container_name`); and all four `LIVE ACCEPTED` modules were proven on one instance (7.8 §2, 7.16 §2.1). Any other shape would be **new and unproven**.
2. **A multi-instance deployment without a shared fan-out breaks §3.2-A/B/C, and breaks them silently.** These are not hypothetical edge cases: they are what `publishToUsers` and `isOnline` mean by definition. The one that **writes data** — `messaging.service.ts:690` notifying "offline" users who are in fact online — is a durable side effect, not a display glitch.
3. **If multi-instance is ever required, it is a feature with a designed seam, not a configuration change.** The port exists for exactly this (`connection-registry.ts:4-16`), so the work is: option **X** (§3.4) + a presence store + an instance-identity/heartbeat story + a delivery count that is actually consumed (today the returned count is discarded at all 20 call sites). Edge affinity (option **Y**) is explicitly **not** sufficient.
4. **The final deployment choice remains UNDECIDED in this document**, because the repository cannot establish it (§2.4). The inputs that would decide it: expected concurrent sockets (M2), the required posture during an API restart (a restart drops all sockets — acceptable because resync is a re-read, and not acceptable if a future design makes the socket stateful), and whether the target environment may run one process.
5. **Three actions are worth taking regardless of that choice**, because they are cheap and reduce uncertainty: **M3** (observe the idle-socket lifetime end-to-end, since no heartbeat exists), a **delivery-count metric** (turns a silent zero into a visible one — the single highest-value observability gap in this review), and **M5** (the two publisher assertions). None of the three requires a topology decision, a service restart, or a change to any consumer.

## §8 — Phase 7.17 (Audit Consumer) — implementation and test plan from the approved design

Prepared from `PHASE-7.11-AUDIT-FAILURE-CONTRACT-DESIGN.md` §8/§9 and `PHASE-7.12-AUDIT-S1-IMPLEMENTATION.md`. **Nothing in this section was implemented, and no consumer code was edited or re-read beyond those two reports.** The audit plane is a *different* plane from realtime (§3.5): nothing here alters a realtime conclusion, and nothing here touches the nine historical events.

### 8.1 Where the design already stands

| stage | state (from the reports) | evidence |
| --- | --- | --- |
| **S0 — interim containment, no code** | available (a log-watch runbook) | 7.11 §8.2 |
| **S1 — typed rejection contract + first-attempt parking in the four relays** | **implemented and green** (7.12): `AUDIT_ACTOR_UNRESOLVED` is produced next to the existing `P2002` check, each relay's `rejected` branch parks on its first attempt, and the log line is deliberately unchanged | 7.12 §1–§2, §4.2 (9 new tests) |
| **S1 step 3 — the consumer's disposition** | **deliberately NOT implemented.** 7.12 §3 records the mandatory stop condition and states plainly that writing an `ack` and calling it a quarantine would be wrong | 7.12 §3.1–§3.5 |
| **S2 — drop `AuditLog_userId_fkey` (identity becomes stored, not referenced)** | not started; two mandatory preconditions (S1 live on every plane; a written decision for the historical residue) | 7.11 §8.4, §8.6 |
| **S3 — durable quarantine / relay-reason column / broker DLX** | not started, and **not justified yet**: 7.11 §8.5 names the three *observed* triggers that would justify it (a producer on `audit.#`, a third write-failure code, an operator needing "why" after the log rotated) | 7.11 §6.2, §8.5 |

### 8.2 The 7.17 scope this review recommends (implementation plan only)

1. **The consumer disposition — the piece 7.12 held.** Make the ingest consumer's `rejected` branch **requeue-by-default** with the code logged (7.11 §4.2d), so no rejection is destroyed by an `ack`. This is the only change that removes the current lossy edge, and it is the reason 7.17 exists.
2. **Keep S3 out of 7.17 unless one of the three triggers is *observed*** (7.11 §8.5). The cheapest S3 variant, if ever needed, is the relay-only reason column (3a) before any ledger (3b) or DLX (3c) — and 3c requires deleting and re-creating the durable queue (a message-loss window).
3. **Do not fold S2 into 7.17.** S2 is a migration stage with its own preconditions and its own data consequence (§8.3); bundling them would put a schema change behind a code change.
4. **Record the residue decision before any S2 deploy**, because S2's deployment is simultaneously the moment the nine become *recordable* and the moment their outbox rows are deleted by the relays (7.11 §8.6). 7.11 recommends **(a) let S2 deliver them** for a production equivalent and **(c) keep them parked with a documented reason** on this dev host. This phase goes no further than carrying that recommendation forward, and **must not** be the place the choice is silently made.
5. **The nine are governed by the 7.15 collection alone.** 7.17 must not reschedule, replay, acknowledge, retry or delete any of them, and must not query them outside that phase's own procedure.

### 8.3 Acceptance tests 7.17 should carry (names and tiers from the approved design)

| tier | test | command (real script names) |
| --- | --- | --- |
| unit | `audit.contract.spec.ts` — the vocabulary is closed *and* honest (two members are write outcomes) | `npm test -- src/platform/audit` |
| unit | `platform-audit.service.spec.ts` — the predicate, case by case | same |
| unit | the four relay specs — first-attempt parking, per plane | `npm test -- src/modules/hr/hr-audit-outbox-relay.spec.ts` (and the commerce/production/financial equivalents) |
| unit | `audit-ingest.consumer.spec.ts` — **nothing is destroyed by default** | `npm test -- src/platform/audit` |
| e2e (dev-only, database-backed) — after S2 | the four S2 cases 7.11 §9.5 names, including `a pre-change event redelivered after S2 is still a duplicate` (the digest fence) | `npm run test:e2e -- test/<new>.e2e-spec.ts` on the existing `jest-e2e.json` project |
| migration (S2 only) | apply with the owner-specific command, **never** the fan-out | `npm run prisma:migrate:core` |

### 8.4 What 7.17 must refuse (from 7.11 §8.7, carried forward)

Writing `userId: null` for a missing actor; mapping the actor onto a surviving service/super-admin user; reviving the deleted user; `jsonb_set`ing the payload; `DELETE`/`ack` to clear the noise; raising `REJECTED_PARK_AFTER_ATTEMPTS`; treating every rejection as transient (the old hot-loop); widening `AUDIT_WRITE_FAILED` to mean "retry forever"; declaring a DLX while no producer exists.

### 8.5 7.17's prerequisites, as they stand at this instant

1. **The 7.15 outcome collection must have reported** (scheduled, one-time, `2026-10-28T16:15:00Z`) — the residue decision depends on its classification.
2. **A phase authorized to edit `apps/api/src`** must exist, because the consumer lives there. Nothing in 7.18A authorizes that.
3. **The three S1 regressions must still be green before the consumer changes** (7.12 §4 recorded them green; this phase did not re-run them, and says so).

## §9 — Operational risk register (bounded, with the evidence and the cheapest next action)

| # | risk | evidence (this review) | severity today | cheapest next action |
| --- | --- | --- | --- | --- |
| 1 | **A publish that reaches nobody is invisible** — the return count is discarded at all 20 call sites, there is no counter and no warn | §3.3; `connection-registry.ts:37,92-131` | low while single-instance, **high** the moment a second instance exists | emit/sum the returned count (one place, no consumer change) |
| 2 | **No heartbeat in either direction**, so an idle socket's lifetime is decided by the OS and any intermediary; the only configured limit is the nginx `3600s` read timeout, which does not exist on the dev stack | §2.1, §2.3; repo-wide search for `ping`/`heartbeat` | unknown — nobody has observed it (M3) | the M3 observation (2 h, one socket, record who closes) |
| 3 | **No jitter in the reconnect backoff** → a synchronised retry wave after an API restart | `RealtimeProvider.tsx:243-251`, `messaging-socket.ts:344-356` | low in dev; a real availability question at scale | add a random factor *when* a phase is allowed to change the consumer (not now) |
| 4 | **Presence is instance-local**, and one path turns that into durable data (`messaging.service.ts:690` notifies "offline" users who are online) | §3.1/§3.2-B | none today (one instance); **high** if replicas are introduced | keep single-instance (§7), or implement option X before any replica |
| 5 | **Each `notification.created` costs 2 GETs for a user on the notifications page** (list + unread count), and a reconnect bumps all channels unconditionally | `PHASE-7.16.1-…md` §10; `RealtimeProvider.tsx:214`; §3.3 | low (one frame per notification per user) | none required; note it in the acceptance record so it is not rediscovered |
| 6 | **The two core-plane publishers have no test at all**, so a payload/audience regression there is caught by nothing | §4.1 last row, §4.2 M5 | medium — it is the bell/toast path | the two assertions (needs an `apps/api/src`-authorized phase) |
| 7 | **A dev `--watch` restart (or any API restart) drops every socket**; the client recovers only by re-reading | `scripts\run-api-dev.cjs` (nest watch), `pm2.dev.config.js:16` `watch: false` (the *dev* watcher is Nest's) | expected behaviour, not a defect | none; the resync design is what makes it survivable |
| 8 | **Payload size is bounded only by the library default** (`maxPayload` 100 MiB, `ws` default) | §2.1 | low (all frames are small hints, and outbound is server-controlled) | optional: set an explicit `maxPayload` when the gateway is next touched |
| 9 | **Inbound abuse is throttled per connection** (30 msgs / 10 s, `messaging.gateway.ts:46-48`) but there is **no cap on concurrent sockets per user or per process** | `connection-registry.ts:55-64` accepts every registration | low in dev; a capacity question in production | M2 soak; a per-user cap if it ever becomes real |
| 10 | **The pre-7.1 realtime probes (`.tmp-rt6*.cjs`) are E2** — it is easy for a later reader to mistake them for evidence | §4.1 note | low, but it has already caused one near-miss in 7.16 §4 item 10 | leave them (WIP must be preserved) and keep this note in the record |

## §10 — Handoff (the order is unchanged; one small first step is added)

1. **Phase 7.15 scheduled collection** — one-time, `2026-10-28T16:15:00Z`, still enabled and untouched. Read its classification of the nine before making any residue decision (§8.2-4).
2. **The two API-side publisher assertions** (M5) — they need a phase allowed to edit `apps/api/src`. They close the only automated gap in the notification/announcement story and are a prerequisite for a meaningful live run of rows 7/8.
3. **Live harnesses** — the only route to `LIVE ACCEPTED` for the remaining rows. §6 reduces the work honestly: **four runs plus one added step** (rows 5/6/10 + the shared 7/8 run, plus the `clockOut` step on `p76`).
4. **One small live observation, first, when the browser is next exercised anyway** (cheap, and it would be the first live evidence for the notification path): *open the bell, publish a notification, and watch the panel list change without reopening it.* Record it as a run id + verdict like any other live result — not as a `LIVE ACCEPTED` promotion until it is written down.
5. **Then 7.17** (audit-consumer disposition, §8), **then 7.18B** — the measured half of 7.18 (M1/M2/M3), now that the topology question is stated rather than assumed.

**Do not start** any of the following without a new phase: API publisher assertions; live harnesses; the consumer change of 7.17; the S2 migration; any change to the 7.15 schedule; any replica of the API process.

## §11 — What this phase declares, and what it does not

**Declared:**

* **The deployment shape in use today is single-instance, and the final shape is UNDECIDED** (§2.4). If replicas are ever introduced, the exact code-level consequences are §3.2-A/B/C — delivery, presence, and a durable notification side effect — and the adapter seam is already designed (§3.4).
* **The event-delivery limitation of the in-process registry is fully specified** from source: one `Map` per process, one `@Global` provider, 20 producers that never check the delivery count, 32 consumers in 30 files.
* **What is measured and what is not** (§4): three frame→refetch samples of one event type, the spec inventories, and 7.13's *writer* numbers — which belong to a different plane and are not realtime performance.
* **The remaining live work is bounded and named** (§6): four harness runs plus one added step cover every `NOT PROVEN (live)` row that is a test problem; one row (12) is a product decision.

**Not declared:**

* **Any `LIVE ACCEPTED` promotion.** The count of live-accepted modules is unchanged: HR attendance, HR mission, production BOM change, commerce purchase (7.8/7.16). No row of the 7.16 matrix was changed, promoted, or re-measured — the matrix files were not written to.
* **Any performance or capacity claim.** The only realtime timing datum in the tree is n = 3 (§4.1); no p95, no throughput, no connections-per-instance, no memory figure is asserted or invented here.
* **Any platform-wide realtime acceptance, cross-tenant conclusion, or production-readiness claim.** None of those dimensions has evidence of any class.
* **Any decision about the nine historical audit-outbox events**, the audit plane's next stage, or the S2 migration. §8 is a plan derived from documents that already exist; nothing was implemented.
* **Any interference with Phase 7.15.** The schedule is unchanged and was only read (§0).

**No-change confirmation.** Files written this phase: **one** — this report. No file under `apps\api\` or `apps\web\` was modified; no schema, migration, database row, user, permission, `.env*`, compose/nginx/pm2/CI configuration was touched; no service was started, stopped, restarted or reconfigured; no worker or relay was activated; no test was run; no Prisma client was regenerated; no secret or token was printed. Git state is identical to the observation instant: `HEAD 6ebdb4cab95fe757caa791705449156e3ca13481`, branch `ui-redesign`, `0` staged, `0` stashes, all WIP preserved.

## §12 — One-line summary

**The platform's realtime fan-out is one in-process `Map` per API process: today's single-instance deployment (dev `pm2` `instances: 1`; compose with a fixed container name, one nginx upstream and no `deploy`/`replicas`) is the only supported shape, a second instance would silently stop delivering events to users held by the other process and would wrongly notify them as offline, the only realtime numbers in the tree are three frame→refetch samples (24–32 ms) while 7.13's 4.6 ms figures belong to a different plane, and the next actions are cheap and ordered — the 7.15 collection, then the two missing publisher assertions, then four live harness runs plus one added step, with 7.17's consumer disposition and the S2 migration each needing their own authorized phase.**
