# Phase 7.24 — Realtime Assurance Audit

| Field | Value |
|---|---|
| Phase | 7.24 — Realtime Assurance Audit |
| Mode | **READ-ONLY** (no code, config, data, service or Git mutation) |
| Repository | `E:\Ariya-Dev` (git toplevel `E:/Ariya-Dev`) |
| Branch | `ui-redesign` |
| HEAD at audit time | `6ebdb4cab95fe757caa791705449156e3ca13481` |
| Working tree at audit time | pre-existing WIP preserved: porcelain 1,025 (staged 0 / ` M` 263 / ` D` 4 / `??` 758), stash 0 |
| Snapshot reference | `ERP_Complete_v1.xml` (33,758,244 B, mtime `2026-10-20T10:05:32Z`) |
| Report status | New file; target verified absent before creation |
| Amendment (2026-10-27) | Owner-authorised implementation pass: **B-724-1** (notifications half) and **B-724-5** landed, with the 99-cap question ruled cap-identical; finding **F-724-19 is RETRACTED** as a misreading of the read-report field. The audit itself stayed read-only — see §13. |
| Live services started/stopped/restarted | **None** |
| Tests executed | **None** (inspection of test sources only) |
| Database / migrations / seeded data touched | **None** |

**Evidence discipline used throughout.** Every claim below is one of:

* **READ** — the cited lines were opened and read in full context.
* **GREP** — only the matching lines were surfaced by a recursive `Select-String`; the
  surrounding body was not read. A `GREP` claim is about *presence/absence of a literal*,
  nothing more.
* **UNKNOWN** — not established. Used instead of guessing.

A test's existence is never treated as evidence that it passes, and static wiring is never
treated as evidence that a frame arrives at runtime.

---

## 1. Executive summary

### 1.1 What the realtime layer actually is

There is **one** browser transport for the whole platform and **one** fan-out registry:

* **Transport** — a single raw-`ws` gateway at path `/ws/messaging`
  (`apps/api/src/messaging/messaging.gateway.ts:58`), mounted through Nest's `WsAdapter`
  (`apps/api/src/core-main.ts:90`, `apps/api/src/main.ts:79`), pinned by
  `apps/api/src/architecture-boundaries.spec.ts:344-346`. Deliberately **not** Socket.IO: no
  fallback transports, no rooms, no extra framing (`messaging.gateway.ts:30-31`).
* **Fan-out** — `InProcessConnectionRegistry`
  (`apps/api/src/messaging/connection-registry.ts:43`), keyed `userId → connectionId → socket`
  (`:53`), publishing one pre-serialised frame to every live socket of every listed user
  (`:92-131`). It is explicitly **process-local** and uses no broker (`:12-15`).
* **Client** — `apps/web/src/components/providers/RealtimeProvider.tsx`, mounted app-wide
  (`apps/web/src/app/layout.tsx:113-115`), which turns events into **channel version bumps**
  rather than data: 5 channels (`:37-42`), a 10-entry event→channel map (`:56-67`), and
  consumers that put the channel version in their fetch-effect dependency array.
* **A second, independent socket client** for the messaging page only:
  `apps/web/src/lib/messaging-socket.ts`, used by
  `apps/web/src/components/core/CoreMessagesView.tsx:24` with its own reconnect,
  per-conversation anchors, and gap recovery via
  `listMessages({ after: anchor, limit: 100 })`.

A **parallel AMQP plane** exists (`NotificationPublisher` → topic exchange `domain_events`,
`apps/api/src/notifications/notification.publisher.ts:62-67,101-106`). It is **not** a UI
transport. Its only in-repo consumers are audit ingest
(`apps/api/src/platform/audit/audit-ingest.consumer.ts:146-164`) and token revocation
(`apps/api/src/platform/auth/token-revocation-feed.ts:134-153`).

> Naming trap recorded for future audits: `apps/api/src/modules/**​/*-audit.gateway.ts` and
> `*-notification.gateway.ts` are **not** WebSocket gateways. They are audit-outbox and
> AMQP-publisher boundaries (`hr-audit.gateway.ts:76-149`, `hr-notification.gateway.ts:22-52`).
> The only `@WebSocketGateway` in the repository is the messaging one.

### 1.2 What works, statically

Eleven event names are genuinely produced onto the socket plane, and six of them form a
complete, statically traceable chain from domain act to a specific refetch in a specific
component:

`notification.created` · `announcement.published` · `request.created` ·
`request.status_changed` · `inventory.changed` · `cms.changed`

The messaging trio (`message.created`, `conversation.updated`, `message.read`) plus the
ephemeral pair (`typing.changed`, `presence.changed`) are also produced, but their real
consumer is the messaging page's own socket client, **not** the channel system.

### 1.3 What is broken or unproven

1. **Two events are mapped by the client and produced by nobody** — `approval.pending` and
   `reminder.created` (`RealtimeProvider.tsx:63-64`; **0** occurrences of either literal in
   `apps/api/src`, counted file-by-file). Reminders do reach the UI, but as
   `notification.created`, because the reminder dispatcher calls
   `NotificationService.createForUser`
   (`apps/api/src/calendar/reminder-dispatcher.service.ts:141`). So the mapping is a dead
   alias, not a missing feature.
2. **One channel has zero consumers** — `messaging`. `conversation.updated` is mapped to it
   (`RealtimeProvider.tsx:60`) and nothing anywhere calls
   `useRealtimeVersion('messaging')` (32 call sites checked). Any badge that relied on the
   channel system for message freshness is not refreshed by that event.
3. **`message.read` is not mapped at all** — absent from `EVENT_CHANNELS`, so the provider
   bumps nothing (`:176`). Reading a conversation in `/admin/messages` therefore does not
   invalidate `inbox`; a dashboard surface showing a messaging unread aggregate keeps its old
   number until some other event arrives.
4. **HR mission notifications are published with no consumer in this repository** —
   `HrNotificationGateway.notify` publishes `mission.submitted` / `mission.approved` / … with
   `recipientEmployeeIds` (`hr-notification.gateway.ts:43-51`), and `recipientEmployeeIds`
   appears **nowhere else** under `apps/` except that file (GREP, 8 hits, all in the
   producer). The file's own comment says "a consumer in Core can create the actual in-app
   notifications" (`:13-21`) — that consumer does not exist here. Realtime *invalidation* for
   mission decisions is wired separately and does work (`mission-approval.service.ts:445`);
   what is missing is the durable notification row.
5. **No heartbeat, no stale-connection detection, no eviction** — neither the gateway, the
   registry, nor either client sends ping/pong or tracks liveness (0 real matches in
   `messaging.gateway.ts`, `connection-registry.ts`, `RealtimeProvider.tsx`,
   `messaging-socket.ts`; the apparent `ping` hits are the substring inside `typing`). A
   half-open socket still reports `readyState === OPEN`, so `isOpen()` stays true and frames
   are written into a dead connection. Recovery depends on the browser eventually firing
   `onclose`.
6. **Fan-out is single-process by construction** — `pm2.dev.config.js:13-14` runs the API as
   `exec_mode: 'fork'`, `instances: 1`. With two API instances, a user connected to instance A
   never receives an event published on instance B, and nothing detects or repairs that.
7. **Unread-count semantics diverge between surfaces** — the bell reads the authoritative
   `GET /notifications/unread-count`; the communications-centre chip derives its number from
   whatever page the tab body happened to load (`limit: 5` for notifications, `pageSize: 10`
   for announcements) even though the announcements response already carries an authoritative
   `unread: total - read`.
8. **Revocation does not close sockets** — the handshake verifies the token once
   (`messaging.gateway.ts:113-150`); the revocation feed updates a deny-set used by the HTTP
   path (`platform/auth/token-revocation.ts:171`). The registry exposes no way to close a
   user's connections, so a revoked token keeps its socket receiving frames.
9. **No publish observability** — all 20 production `publishToUsers` call sites discard the
   delivered count, so "zero recipients" and "every write failed" look identical to success
   except for a `debug`/`warn` log line (`connection-registry.ts:98,122`).

### 1.4 Live behaviour

**No live behaviour was verified in this phase.** Historical live captures exist from Phase
7.19 (`docs/evidence/phase-7.19/manifest.json`: 5 `realtimeFrameCaptured` fields covering
`announcement.published`, `message.created` / `conversation.updated`, and
`notification.created`). Those describe what was observed *then*, on *that* build; they are
not evidence about the current HEAD.

---

## 2. Repository and snapshot scope

### 2.1 Repository state at audit time

| Check | Result |
|---|---|
| `git rev-parse --show-toplevel` | `E:/Ariya-Dev` |
| `git rev-parse --abbrev-ref HEAD` | `ui-redesign` |
| `git rev-parse HEAD` | `6ebdb4cab95fe757caa791705449156e3ca13481` |
| `git status --porcelain` | 1,025 entries — staged 0, ` M` 263, ` D` 4, `??` 758 |
| `git stash list` | 0 entries |
| Pre-existing WIP overwritten/removed | **No** — every command was read-only (`rev-parse`, `status`, `stash list`, `Get-ChildItem`, `Select-String`, `Get-Content`) |

The working tree was dirty **before** this phase and stayed dirty in exactly the same shape.
The only file this phase created is this report.

### 2.2 Where the realtime implementation lives (authoritative inventory)

| Layer | Files |
|---|---|
| Socket gateway | `apps/api/src/messaging/messaging.gateway.ts` (444 lines) |
| Fan-out registry | `apps/api/src/messaging/connection-registry.ts`, `connection-registry.module.ts` |
| Domain fan-out adapters | `apps/api/src/modules/cms/cms-realtime.ts`, `apps/api/src/modules/inventory/inventory-realtime.ts` |
| Producers inside services | `announcements/announcement.service.ts`, `notifications/notification.service.ts`, `messaging/messaging.service.ts`, `modules/financial/check-request/check-request.service.ts`, `modules/hr/attendance/attendance.service.ts`, `modules/hr/leave/{leave,leave-approval}.service.ts`, `modules/hr/mission/{mission,mission-approval}.service.ts`, `modules/production/bom/bom.service.ts`, `modules/production/bom-change/bom-change.service.ts` |
| AMQP publisher (not UI) | `apps/api/src/notifications/notification.publisher.ts` |
| AMQP consumers (not UI) | `apps/api/src/platform/audit/audit-ingest.consumer.ts`, `apps/api/src/platform/auth/token-revocation-feed.ts` |
| Client (channel system) | `apps/web/src/components/providers/RealtimeProvider.tsx` (337 lines) |
| Client (messaging page) | `apps/web/src/lib/messaging-socket.ts` + `apps/web/src/components/core/CoreMessagesView.tsx` |
| Consumers | 30 files / 32 `useRealtimeVersion` call sites (§7.1 census) |
| Tests (realtime-focused) | 25 spec files + 1 e2e that opens a real socket (§8) |

### 2.3 Snapshot vs repository — recorded drift (no source modified)

`ERP_Complete_v1.xml` is a **stale reference** for the realtime layer. Literal occurrence counts
in the file (`Select-String -SimpleMatch`, whole file, one pass):

| Token | XML matching lines | Reading |
|---|---|---|
| `connection-registry` | 10 | snapshot knows the registry |
| `publishToUsers` | 30 | snapshot knows the fan-out API |
| `ws/messaging` | 27 | snapshot knows the transport path |
| `messaging-socket` | 7 | snapshot knows the messaging client |
| `notification.created` | 2 | barely present |
| `WebSocketGateway` | 2 | only the messaging gateway |
| `RealtimeProvider` | **0** | **absent from the snapshot** |
| `useRealtimeVersion` | **0** | **absent** |
| `announcement.published` | **0** | **absent** |
| `request.status_changed` | **0** | **absent** |
| `inventory.changed` | **0** | **absent** |
| `cms.changed` | **0** | **absent** |

**Conclusion:** the snapshot predates the platform-wide channel layer and every cross-module
event (`announcement.published`, `request.*`, `inventory.changed`, `cms.changed`). Auditing
realtime from the XML alone would have produced two false negatives ("announcements and
work-item statuses have no realtime") and one false positive ("messaging is the realtime
product"). Where the two disagree, this report follows the repository, as instructed.

### 2.4 Scope boundaries

In scope: the eleven socket events, the AMQP plane only where it is *expected* to reach the UI,
the client channel system, the messaging page socket, unread counters, and the tests that claim
to cover them.

Out of scope (and not read): `E:\ERP`, production, `publish-work`, backups, PM2 output
directories. No file under those paths was opened.

---

## 3. Realtime architecture (as built)

### 3.1 Component and data flow

```mermaid
flowchart LR
  subgraph API["apps/api — single process (pm2 fork, instances: 1)"]
    SVC["Domain services<br/>notification · announcement · messaging<br/>check-request · attendance · leave · mission<br/>bom · bom-change"]
    CMSF["CmsChangeFanout<br/>cms-realtime.ts:47"]
    INVF["InventoryChangeFanout<br/>inventory-realtime.ts:43"]
    REG["InProcessConnectionRegistry<br/>userId → connectionId → socket<br/>connection-registry.ts:92-131"]
    GW["MessagingGateway<br/>@WebSocketGateway path '/ws/messaging'<br/>handshake auth via ?token=<br/>messaging.gateway.ts:58,113-150"]
    PUB["NotificationPublisher → AMQP topic<br/>exchange domain_events<br/>notification.publisher.ts:62-67"]
    CON1["audit-ingest.consumer.ts<br/>binding audit.#"]
    CON2["token-revocation-feed.ts<br/>binding platform.revocation@v1"]
    SVC --> REG
    CMSF --> REG
    INVF --> REG
    SVC -.-> PUB
    PUB --> CON1
    PUB --> CON2
    REG --> GW
  end

  subgraph BROWSER["apps/web — per tab"]
    RP["RealtimeProvider<br/>5 channels · EVENT_CHANNELS · 60s dedupe<br/>backoff 1s→30s · bumps ALL on open"]
    MS["MessagingSocket (messaging page only)<br/>anchors + gap recovery"]
    C1["Bell · Notifications view · NotificationsBody"]
    C2["Announcements body"]
    C3["Inbox consumers (17 files)<br/>HR · financial · production · commerce · dashboard"]
    C4["Shared consumers (9 files)<br/>blog admin · inventory"]
  end

  GW -- "frame {event,data}" --> RP
  GW -- "same frame, second client" --> MS
  RP -- notifications / announcements --> C1
  RP -- announcements --> C2
  RP -- inbox --> C3
  RP -- shared --> C4
  C1 -- "GET /notifications/unread-count<br/>GET /notifications" --> API
  C2 -- "GET /announcements" --> API
  C3 -- "authorized list/queue reads" --> API
  C4 -- "GET /blog/admin · GET /inventory/*" --> API
```

### 3.2 One event, step by step (the shape every flow follows)

```mermaid
sequenceDiagram
  autonumber
  participant D as Domain service
  participant DB as Postgres
  participant R as InProcessConnectionRegistry
  participant G as MessagingGateway
  participant P as RealtimeProvider (web)
  participant C as Consumer component
  participant A as Authorized API route

  D->>DB: commit the business mutation (first)
  D->>R: publishToUsers(server-resolved userIds, event, hint)
  R->>R: JSON.stringify once; dedupe userIds; skip closed sockets
  R->>G: connection.send(frame)
  G-->>P: {event, data} over /ws/messaging
  P->>P: replayKey dedupe (60s) → EVENT_CHANNELS[event]
  P->>P: bump(channel versions)
  P->>C: re-render with new version value
  C->>A: re-run its own authorized read (version is an effect dep)
  A-->>C: tenant-scoped, caller-scoped data
  C->>C: visible UI update
```

Two properties follow directly from this shape and are worth stating because several findings
depend on them:

* **A frame carries no data of record.** Payloads are hints (`{id}`, `{id,title}`,
  `{id,kind,status}`, `{resource,id}`, `{entity,id}`). Nothing is rendered from a frame, so a
  forged or stale frame can only cause a harmless refetch — provided the consumer's endpoint is
  authorized, which §6 checks.
* **There is no replay and no queue.** Postgres is the source of truth and the *only* gap
  repair is (a) the client's `onopen` bump of all channels (`RealtimeProvider.tsx:209-215`) and
  (b) the messaging page's anchor-based `listMessages({ after })` recovery. An event produced
  while a socket is down is simply lost; the next reconnect re-reads.

---

## 4. End-to-end traceability matrix

The required 14 columns are split into two tables joined by the same row id: **4.A** covers
columns 1–6 (producer → transport), **4.B** covers columns 7–14 (mapping → observable UI →
evidence). Every row is one event or business action found in the repository.

### 4.A Producer → transport

| ID | Event | Producer (file:line) | Payload / schema | Recipient selection | Transport / fan-out |
|---|---|---|---|---|---|
| E1 | `notification.created` | `apps/api/src/notifications/notification.service.ts:257` (single creation path `createForUser`, `:226-267`) | `{id,type,title,sourceType,sourceId,createdAt}` | exactly one user: `[user.id]`, resolved from the inserted row; caller-supplied `tenantId` is only an assertion (`:236-238`) | in-process registry → `/ws/messaging` |
| E2 | `announcement.published` | `apps/api/src/announcements/announcement.service.ts:198-206` (after the transaction resolves, `:192`) | `{id,title,publishedAt}` | `publishedAudienceUserIds(tenantId,id)` — ALL→tenant users, USERS→explicit recipients, GROUPS→**nobody** (fail-closed) | same |
| E3 | `message.created` | `apps/api/src/messaging/messaging.service.ts:678` inside `announceMessage` (`:670-709`) | full `MessageDto` | `memberIds(conversationId)` (`:676`) — every member, sender included | same; plus per-member `conversation.updated` (`:684`); offline non-sender members get a durable notification via `createForUser` (`:689-708`) |
| E4 | `conversation.updated` | `messaging.service.ts:451` (group create), `:491` (direct create), `:684` (per member), `:756` (after markRead, self only) | `ConversationDto` incl. that member's `unreadCount` | invitees / the other participant / each member / the reader | same |
| E5 | `message.read` | `messaging.service.ts:746` in `markRead` (`:728-760`) | `{conversationId,userId,lastReadAt}` | every member of the conversation | same |
| E6 | `typing.changed` | `messaging.service.ts:776` | `{conversationId,userId,isTyping}` | members except the author | same (ephemeral, never persisted) |
| E7 | `presence.changed` | `messaging.service.ts:795` (`announcePresence`, called from gateway `:175`, `:188`) | `{userId,status}` | co-members of the user's conversations only | same |
| E8 | `request.created` | `apps/api/src/modules/hr/leave/leave.service.ts:480`; `apps/api/src/modules/hr/mission/mission.service.ts:798` | `{id,kind,status}` | routed direct manager (leave) / approvers (mission), resolved employee→`userId`, actor excluded (`leave.service.ts:495-509`, `mission.service.ts:576-590`) | same |
| E9 | `request.status_changed` | `modules/financial/check-request/check-request.service.ts:329`; `modules/hr/attendance/attendance.service.ts:551`; `modules/hr/leave/leave-approval.service.ts:446`; `modules/hr/leave/leave.service.ts:915`; `modules/hr/mission/mission-approval.service.ts:445`; `modules/hr/mission/mission.service.ts:563`; `modules/production/bom/bom.service.ts:676`; `modules/production/bom-change/bom-change.service.ts:841` | `{id,kind,status}` — `status` is a **string** for HR/production and a **number** for check-request | per producer: requester + still-open approvers (HR), requester only (BOM/BOM-change), permission holders (attendance), explicit ids (check-request); actor always excluded | same |
| E10 | `inventory.changed` | `apps/api/src/modules/inventory/inventory-realtime.ts:43` | `{entity,id}` (`entity`: stock/item/warehouse/count/transfer) | `PERMISSION_AUDIENCE.userIdsWithPermission(tenantId, inventory.read)` (`:41`); actor **not** excluded by design (`:39-40`) | same |
| E11 | `cms.changed` | `apps/api/src/modules/cms/cms-realtime.ts:47` | `{resource,id}` (`post`/`media`) | `userIdsWithPermission(tenantId, blog.read)` (`:45`), tenant resolved via `USER_DIRECTORY.findTenantId` (`:41`) | same |
| E12 | `approval.pending` | **none** — 0 occurrences of the literal in `apps/api/src` (GREP) | — | — | — |
| E13 | `reminder.created` | **none** — 0 occurrences in `apps/api/src` (GREP). Reminders fire as `notification.created`: `calendar/reminder-dispatcher.service.ts:141` inside `processDue`, driven by `setInterval` (`:73`, `REMINDER_TICK_MS`) | — | — | via E1 |
| E14 | `mission.submitted` / `mission.resubmitted` / `mission.approved` / `mission.rejected` / `mission.correction` / `mission.next_approver` | `apps/api/src/modules/hr/hr-notification.gateway.ts:43-51` → `NotificationPublisher.publish` → AMQP `domain_events` | `{correlationId,tenantId,missionRequestId,employeeId,recipientEmployeeIds,reason,emittedAt}` | `recipientEmployeeIds` (employee ids, **not** user ids) | **AMQP**, not the socket plane. No in-repo consumer binds these routing keys (`recipientEmployeeIds` appears nowhere else under `apps/`; the only two AMQP consumers bind `audit.#` and `platform.revocation@v1`) |

**Side note on E14 vs Commerce.** Commerce does **not** depend on AMQP for in-app alerts: its
gateway writes rows directly through `NotificationService.createForUser`
(`modules/commerce/commerce-notification.gateway.ts:136-174`, called from
`quotation.service.ts:162`), which means every Commerce alert arrives as **E1**. Only the HR
mission family publishes with no consumer in this repository.

### 4.B Mapping → UI → evidence

Status vocabulary is fixed by the phase prompt. "Static" means the chain is traceable in code;
it never means a frame was observed.

| ID | Channel(s) (`RealtimeProvider.tsx`) | Consumer & subscription location | Refetched endpoint | Expected visible change | Test evidence | Failure / recovery | Status | Missing evidence / next step |
|---|---|---|---|---|---|---|---|---|
| E1 | `notifications`, `inbox` (`:57`) | `CoreNotificationBell.tsx:89`; `CoreNotificationsView.tsx:84`; `CoreDashboardWidgets.tsx:185` (`NotificationsBody`); toast (`RealtimeProvider.tsx:178-187`) | `GET /notifications/unread-count`, `GET /notifications` (`notification.controller.ts:38-40`); dashboard uses `listNotifications({limit:5})` (`CoreDashboardWidgets.tsx:170`) | bell badge increments; open list prepends the row; dashboard card refreshes; toast appears (7 s, `:150`) | `CoreNotificationBell.realtime.spec.tsx:176,204,217`; `CoreNotificationsView.realtime.spec.tsx:165`; `notification.service.spec.ts` (recipient/tenant rules); Phase 7.19 live capture | reconnect bumps all channels (`:214`); no replay; frame lost while down | **VERIFIED BY STATIC EVIDENCE** (live captured on the 7.19 build) | recipient-side live proof on current HEAD |
| E2 | `announcements`, `inbox` (`:58`) | `CoreAnnouncements.tsx:184` → `listAnnouncements(page,management)` (`:187`); `CoreHomeMetrics.tsx:77`; toast | `GET /announcements` (`announcement.controller.ts:16`) | announcements list refreshes; dashboard announcement count refreshes; toast | `CoreAnnouncements.realtime.spec.tsx:83`; `announcement.service.spec.ts:75` | same as E1 | **VERIFIED BY STATIC EVIDENCE** | audience resolution for `GROUPS` yields **nobody** (`announcement.service.ts:196`, `:281`); no test asserts a recipient actually receives it |
| E3 | `messaging`, `inbox` (`:59`) | `inbox` → `CoreDashboardActionWidgets.tsx:349` (`fetchHomeInbox`), `CoreHomeMetrics.tsx:57`; `messaging` → **no consumer anywhere**; the thread itself updates through the page's own socket (`CoreMessagesView.tsx:24,175-183,226`, merged by id/clientMessageId `:58-75`) | `fetchHomeInbox()` (`home-inbox-api`); messaging page uses `listMessages` + socket frames | home-inbox messaging source and pending counts refresh; thread row appears without reload | `connection-registry.spec.ts:206-215,226-230`; `messaging.gateway.spec.ts:191-204`; `apps/api/test/messaging.e2e-spec.ts:191` (real socket, live env) | offline members get a durable notification instead (`messaging.service.ts:689-708`); reconnect bump + anchor recovery — note: the recovery only advances for **conversations still subscribed**, and `CoreMessagesView` unsubscribes by switching `activeId` without calling `unsubscribe` | **VERIFIED BY STATIC EVIDENCE · LIVE BEHAVIOR NOT VERIFIED** | recipient-side live proof; the dead `messaging` channel is finding F-724-07 |
| E4 | `messaging` (`:60`) | **none** — no `useRealtimeVersion('messaging')` call exists; only `messaging-socket.ts:268-274` handles the event for the open conversation | none (no consumer refetch) | conversation list order/last-message label in `/admin/messages` only | `messaging.gateway.spec.ts`; `messaging.e2e-spec.ts` | none beyond reconnect | **PARTIALLY WIRED** | a mapped channel with zero subscribers is either a missing consumer or a mapping that should be deleted — owner decision |
| E5 | **not mapped** (absent from `:56-67`) | `messaging-socket.ts` handles `message.read`; no channel consumer | none | read state inside the thread; **not** the bell, **not** the communications chip, **not** the home-inbox messaging unread | none found that asserts cross-surface propagation | reconnect only | **PARTIALLY WIRED** | `home-inbox` exposes `messaging.unreadCount` (`core-inbox.sources.ts:20`, `:32`) and `AttentionBody` reads it — a read therefore leaves that figure stale until another event |
| E6 | **not mapped** (intentional) | `messaging-socket.ts:286-288` | none | "typing…" indicator | `messaging-socket.spec.ts` | ephemeral, no persistence | **VERIFIED BY STATIC EVIDENCE** | — |
| E7 | **not mapped** (intentional) | `messaging-socket.ts` presence frame; gateway announces on connect/disconnect (`messaging.gateway.ts:175,188`) | none | online dot in messaging | `connection-registry.spec.ts:112-127`; `messaging.gateway.spec.ts:242-256` | last socket closing announces offline (`:185-189`) | **VERIFIED BY STATIC EVIDENCE** | — |

| E8 | `inbox` (`:61`) | `HrLeaveApprovalView.tsx:265` → `fetchMyLeaveApprovals()` (`:273`); `HrMissionApprovalView.tsx:161`; `HrLeaveTeamView.tsx:79`; `HrMissionTeamView.tsx:79` | the approval queue reads of those views (HR leave/mission APIs) | a newly routed request appears in the approver's queue without a reload | `leave-fanout.spec.ts:73`; `mission-fanout.spec.ts:128`; `hr-realtime.spec.tsx:505,606,709`; live harness `phase74-mission-live-e2e.mjs:847` | reconnect bump; no polling fallback | **VERIFIED BY STATIC EVIDENCE** | recipient-side live proof |
| E9 | `inbox` (`:62`) | `CheckRequestListView.tsx:74`; `HrAttendanceView.tsx:257`; `HrMyAttendanceView.tsx:241,983,1080`; `HrTrafficReportView.tsx:292`; `HrPersonnelTrafficReportView.tsx:158`; `ProductionBomListView.tsx:154`, `ProductionBomDetailView.tsx:87`, `ProductionBomChangeListView.tsx:131`, `ProductionBomChangeDetailView.tsx:130`; `CommerceTasksView.tsx:143`; `CommercePurchaseDetailView.tsx:257` (**only 3 of 8 section reads**, see §7.3) | respective list/queue/detail reads | status chip, queue row, register line update in place | `check-request-fanout.spec.ts:114,128,169`; `attendance-fanout.spec.ts:117`; `leave-fanout.spec.ts:118`; `mission-fanout.spec.ts:164`; `bom-change-fanout.spec.ts:72`; `hr-realtime.spec.tsx:538-764`; `production-realtime.spec.tsx`; live `p76-attendance-realtime-live-e2e.mjs:837,956` | reconnect bump; dedupe is per `event:id:kind:status` (`RealtimeProvider.tsx:100-108`) so a second transition on the same row still lands | **VERIFIED BY STATIC EVIDENCE** | commerce detail's non-versioned sections (F-724-09) |
| E10 | `shared` (`:65`) | `InventoryStockView.tsx:136`, `InventoryCountsView.tsx:127`, `InventoryHomeView.tsx:209`, `InventoryItemsView.tsx:110`, `InventoryMovementsView.tsx:262`, `InventoryTransfersView.tsx:176`, `InventoryWarehousesView.tsx:135` | inventory register reads (`inventory-api`) | balances/registers refresh after any stock move, in every open tab of every `inventory.read` holder | `inventory-realtime.spec.ts:30,58`; `InventoryStockView.realtime.spec.tsx:228,262,285` | reconnect bump; actor receives their own event (deliberate, `:39-40`) | **VERIFIED BY STATIC EVIDENCE** | a permission-audience fan-out of this size has no live/scale test |
| E11 | `shared` (`:66`) | `BlogListView.tsx:83`; `BlogEditForm.tsx:81` | `GET /blog/admin` list/detail (`cms-api`) | admin list refreshes on create/publish/delete; an **open, dirty** editor keeps its input and shows a notice instead of overwriting (consumer-audit read: `BlogEditForm.tsx:141-145`, notice at `:429`) | `BlogListView.realtime.spec.tsx:165,192,216,229`; `BlogEditForm.realtime.spec.tsx` | reconnect bump; dirty-form protection is intentional | **VERIFIED BY STATIC EVIDENCE** | — |
| E12 | `inbox` (`:63`) | would be the 19 inbox call sites | n/a | nothing, ever | none | n/a | **MISSING PRODUCER** | delete the mapping or identify the intended producer (owner decision) |
| E13 | `inbox` (`:64`) | would be the 19 inbox call sites | n/a | reminders *do* refresh `CoreHomeMetrics.upcomingReminders` (`CoreHomeMetrics.tsx:78`) — but through **E1**, because the dispatcher writes a notification | `reminder-dispatcher.service.spec.ts:150` (recipient/tenant) | n/a | **MISSING PRODUCER** (dead alias; user-visible behaviour intact via E1) | same decision as E12 |
| E14 | n/a (AMQP) | **no consumer** in this repository | n/a | the mission approval **queue** still refreshes via E9; no Notification-Centre row, no toast, no bell increment for `mission.*` | `commerce-gateways.spec.ts:111-115,252-254` covers the *Commerce* direct path, not this one | AMQP publish failure is recorded as an `AuditDispatch` retry (`notification.publisher.ts:144-162`); an unconfigured broker is an explicit failure state (`:75-85`) | **MISSING CONSUMER** | either a Core consumer must be written, or mission notifications must call `createForUser` directly like Commerce does |

### 4.C What the matrix establishes

* **Producer coverage is good, consumer coverage is uneven.** 11 event names reach sockets from
  20 call sites; 2 mapped names have no producer; 1 channel has no consumer.
* **The only two structurally absent links are E12/E13 (no producer) and E14 (no consumer).**
  Neither is a "realtime is broken" claim: E1–E11 all have a producer, a recipient rule, a
  client mapping, a consumer, and a refetch.
* **No event carries authoritative data.** Every payload is a hint, which is why recipient
  selection is the single security-critical decision in the whole chain — and it is resolved
  server-side in every producer (see §6).

---

## 5. Confirmed findings and unresolved hypotheses

### 5.1 Confirmed by static evidence (not hypotheses)

| ID | Finding | Evidence | Class |
|---|---|---|---|
| F-724-01 | Fan-out is process-local; the deployment runs exactly one API instance. A second instance, or a restart mid-flight, silently loses events (recovered only by a client reconnect). | `connection-registry.ts:12-15,43-53`; `pm2.dev.config.js:13-14`; no broker on the socket path | P1 |
| F-724-02 | No heartbeat / liveness probe on either side, and no eviction of dead sockets beyond `readyState` checks. A half-open TCP connection keeps `isOpen()` true and frames vanish. | `connection-registry.ts:82-85,110-114`; `messaging.gateway.ts` has no ping/pong; `RealtimeProvider.tsx` has no ping/pong and ignores `onerror` (`:241`) | P1 |
| F-724-03 | The HR mission notification family is published to `domain_events` and consumed by nothing in this repository. `recipientEmployeeIds` exists only in the producer. | `hr-notification.gateway.ts:13-21,43-51`; only AMQP consumers are `audit-ingest.consumer.ts:146-164` and `token-revocation-feed.ts:134-153` | P1 |
| F-724-04 | The communications-centre chip and the bell use different definitions of "unread": the chip counts the rows of the page it happened to load; the bell reads the authoritative aggregate. | `CoreCommunicationsCenter.tsx:50-57,88-95`; `CoreDashboardWidgets.tsx:170,194-196,202`; `announcement.service.ts:316,340` — **withdrawn with F-724-19 (§13.1)**: that field belongs to the read report of one announcement, not to the list the chip reads; `CoreAnnouncements.tsx:194-196`; `notification.controller.ts:38-40` | P2 |
| F-724-05 | `message.read` is not in `EVENT_CHANNELS`, so it invalidates no channel; the home-inbox `messaging.unreadCount` source therefore cannot be refreshed by a read. | `RealtimeProvider.tsx:56-67,176`; `core-inbox.sources.ts:20,32`; `CoreDashboardActionWidgets.tsx:349-350` | P2 |
| F-724-06 | No server-side socket eviction on token revocation. The handshake is the only verification point. | `messaging.gateway.ts:113-150`; `connection-registry.ts` exposes no close-all; `token-revocation.ts:171` (HTTP deny-set only) | P2 |
| F-724-07 | Three dead wiring entries: `approval.pending` and `reminder.created` have no producer; the `messaging` channel has no consumer. | `RealtimeProvider.tsx:59-64`; 0 literal hits in `apps/api/src`; 32 `useRealtimeVersion` call sites contain no `'messaging'` | P3 |
| F-724-08 | Publish outcomes are unobservable: the delivered count from `publishToUsers` is discarded at all 20 production call sites; only `debug`/`warn` lines exist. | `connection-registry.ts:92-131` returns a number; every caller ignores it (e.g. `notification.service.ts:257`, `announcement.service.ts:201`, `inventory-realtime.ts:43`) | P2 |
| F-724-09 | Commerce purchase detail is only partially invalidated: 3 of its 8 section reads depend on `inboxVersion`; payments/plans/quotations, receipts/postings/workflow, returns and groups do not. | `CommercePurchaseDetailView.tsx:392,439,455,465,476,496,511,541` | P2 |
| F-724-10 | Reconnect does not resync selectively: `bump(ALL_CHANNELS)` runs on every open, so all 30 consumer files refetch at once after any network blip. | `RealtimeProvider.tsx:209-215`; consumer census §7.1 | P2 |
| F-724-11 | Token is carried in the WebSocket URL query string. | `RealtimeProvider.tsx:206`; `messagingSocketUrl` (asserted at `messaging-socket.spec.ts:162`) | P2 |
| F-724-12 | A `GROUPS`-audience announcement fans out to **nobody** (fail-closed), with no operator-visible signal. | `announcement.service.ts:196` and the `resolvable:false` branch at `:281` | P2 |
| F-724-13 | The `ERP_Complete_v1.xml` snapshot predates the entire platform channel layer. | §2.3 token counts | P3 |
| F-724-14 | `*-audit.gateway.ts` / `*-notification.gateway.ts` are not WebSocket gateways, despite the name. | `hr-audit.gateway.ts:76`; `hr-notification.gateway.ts:23`; only `messaging.gateway.ts:58` carries `@WebSocketGateway` | P3 |
| F-724-15 | `useRealtimeStatus` is exported and never used: no surface tells the user the socket is down. | definition `RealtimeProvider.tsx:335`; zero consumers (GREP) | P3 |

### 5.2 Unresolved hypotheses (explicitly NOT promoted to defects)

| ID | Hypothesis | Why it is not confirmed | Cheapest confirmation |
|---|---|---|---|
| H-724-01 | A `message.read` leaves the dashboard/home-inbox messaging unread figure stale for as long as no other event arrives | the wiring gap is confirmed; the user-visible duration depends on how long the user stays on the dashboard and whether other events land | open two browsers, read a conversation in one, watch the other's home inbox — **needs a live run (authorization)** |
| H-724-02 | The 60 s dedupe window can swallow a *legitimate* repeat of the same transition on the same row | the key is `event:id:kind:status` (`:100-108`); whether any workflow can return to the same status within 60 s was not established | enumerate status graphs for check-request/leave/mission/BOM (static, no authorization needed) |
| H-724-03 | Reconnect bursts (F-724-10) can produce a request spike against the API | no measurement was taken | instrument a dev browser session — **live run needed** |
| H-724-04 | A proxy/load balancer in front of the API may log the `?token=` query string | no access log was inspected (production paths are out of scope) | inspect proxy config/log format — **authorization + evidence access** |
| H-724-05 | Realtime behaviour differs between the combined runtime (`core-main.ts`) and the split runtimes (`main.ts`, `cms-main.ts`) for non-Core domains | `@WebSocketGateway` is registered in the messaging module only; whether every runtime imports it was not traced | static import trace of `MessagingModule` per bootstrap — no authorization needed |

---

## 6. Security and multi-instance assessment

### 6.1 Connection establishment

| Question | Answer | Evidence |
|---|---|---|
| How is the socket authenticated? | `?token=` query parameter, read **only** from the URL, never from a frame, so an open socket cannot re-authenticate as someone else | `messaging.gateway.ts:83-95` |
| Who decides what a valid token is? | The same `TokenVerifier` the HTTP guard chain uses — one definition per process, not a second weaker copy | `messaging.gateway.ts:70-77,122` |
| Asymmetric tokens | Verified claims are authoritative; **no database read** at handshake; `tid` becomes the socket's tenant | `:124-131` |
| Legacy tokens | User re-read; `tokenVersion` and existence are re-checked so a deleted or re-versioned account cannot hold a socket | `:133-145` |
| Failure mode | `error` frame then close code **4401**; the socket is never left open anonymously | `:44,97-104,146-149` |
| Client handling of 4401 | Refreshes the token once, then reconnects — explicitly not an infinite retry of the same token | `RealtimeProvider.tsx:226-237` |
| Per-connection tenancy captured? | Yes (`state.tenantId`, `:164`) but **not enforced at the transport layer** — deliberate: "no authorization logic of its own" | `:22-28` |

### 6.2 Subscription and delivery authorization

There are **no rooms and no server-side subscription registry**. `conversation.subscribe` is an
explicit *authorization probe*: it asks the service whether the caller may see the conversation
and answers with `conversation.subscribed` or an `error` frame (`messaging.gateway.ts:292-322`).
Fan-out itself is by user id, and the service re-checks membership on every read and write
(`messaging.service.ts:734,773`).

Consequence worth stating plainly: **the only place a recipient set can be wrong is the
producer**, because the transport delivers to whoever the producer names. All producer families
resolve recipients server-side from tenant-scoped state:

| Producer family | Resolution | Tenant scoping |
|---|---|---|
| Notifications | single `user.id` from the freshly inserted row | recipient's own tenant is snapshotted; a caller-supplied tenant mismatch is refused (`notification.service.ts:236-238`) |
| Announcements | `publishedAudienceUserIds(tenantId, id)` — the same rule the read path applies | tenant from the actor, rows filtered by `tenantId` in the same transaction (`announcement.service.ts:157,176`) |
| HR work items | employee → `userId` lookups **scoped by `actor.tenantId`**, actor excluded | `leave.service.ts:504`; `mission.service.ts:585`; `leave-approval.service.ts:437-442`; `mission-approval.service.ts:435-441` |
| Attendance | permission holders for `HR_ATTENDANCE_READ` **plus** the flow's own rows | `attendance.service.ts:537-541` |
| Inventory / CMS | `PERMISSION_AUDIENCE.userIdsWithPermission(tenantId, …)` | `inventory-realtime.ts:41`; `cms-realtime.ts:41-45` |
| Messaging | conversation members only; presence limited to co-members | `messaging.service.ts:676,789-795` |

**No cross-user or cross-tenant delivery path was found by static inspection.** What was *not*
found is equally important: the registry itself has no tenant parameter
(`connection-registry.ts:37`), so there is exactly **one** line of defence — the producer. A
future producer that passes an unscoped id would be delivered without complaint. That is a
defence-in-depth gap, not a demonstrated leak (F-724-17).

### 6.3 Credential exposure and lifecycle

* The access token is in the URL (`?token=`). Browsers cannot set headers on a WebSocket, and the
  code documents the constraint (`messaging.gateway.ts:33-35`), but the value necessarily travels
  through anything that logs request lines. **Whether any proxy or access log records it was not
  inspected** (H-724-04). The provider does not persist it itself; it obtains it from the existing
  auth helpers (`RealtimeProvider.tsx:196-199`).
* **Revocation is not pushed to sockets.** `TokenRevocationFeed` maintains a deny-set for HTTP
  (`token-revocation.ts:171`), and nothing can close a user's connections: the registry's port
  exposes `register`, `unregister`, `isOnline`, `onlineAmong`, `publishToUsers` only. A revoked
  token therefore keeps receiving frames until the tab closes or the client reconnects and is
  refused (F-724-06).
* **Frame validation is strict**: each inbound payload is coerced with `class-transformer` and
  validated with `whitelist`/`forbidNonWhitelisted`/`forbidUnknownValues`, mirroring the HTTP pipe;
  a malformed frame produces an `error` frame and is dropped without closing the socket
  (`messaging.gateway.ts:244-270`).
* **Throttling covers one path only**: `message.send`, 30 per 10 s per connection
  (`:46-48,217-233`). `conversation.subscribe`, `typing.*` and `message.read` are unmetered (P3).
  No maximum frame size is configured in this repository, and the `ws` default was not verified
  (UNKNOWN).

### 6.4 Multi-instance, workers, and fan-out cardinality

| Question | Answer | Evidence |
|---|---|---|
| Is fan-out shared between processes? | **No.** "A single Core process owns its own connections" | `connection-registry.ts:12-15` |
| How many API instances run? | 1 (`exec_mode: 'fork'`, `instances: 1`) | `pm2.dev.config.js:13-14` |
| Do worker-like processes publish UI events? | The only background loops found are in-process intervals (`reminder-dispatcher.service.ts:73`), not separate workers; audit relays write to AMQP, not to sockets | `reminder-dispatcher.service.ts:18-27,73` |
| Failure mode with 2 instances | (a) a user on A never receives an event published on B — silently; (b) `isOnline()` is wrong across instances, so `messaging.service.ts:689-691` treats a user connected to B as **offline** and writes a durable "new message" notification for a message they are watching live; (c) presence flips to offline when the last socket *on that instance* closes | `messaging.service.ts:689-691,788-795`; `connection-registry.ts:78-90` |
| Is a scale-out adapter available? | The interface is designed for one (`ConnectionRegistryPort`, `:26-38`) but no Redis/AMQP-backed implementation exists in the repository | GREP: no other `implements ConnectionRegistryPort` |

**F-724-16** (P2 while the deployment stays single-instance, P1 the moment it is scaled):
`isOnline`-driven behaviour is only correct under the single-instance assumption that
`pm2.dev.config.js` happens to guarantee.

**F-724-17** (P2): no tenant dimension in the registry port; isolation is producer-only.

---

## 7. UI freshness and unread-count consistency

### 7.1 Channel consumer census (32 call sites / 30 files)

| Channel | Files | Sites | Consumers |
|---|---|---|---|
| `notifications` | 3 | 3 | `CoreNotificationBell.tsx:89`, `CoreNotificationsView.tsx:84`, `CoreDashboardWidgets.tsx:185` |
| `announcements` | 1 | 1 | `CoreAnnouncements.tsx:184` |
| `inbox` | 17 | 19 | `CoreDashboardActionWidgets.tsx:349`, `CoreHomeMetrics.tsx:57`, `CommercePurchaseDetailView.tsx:257`, `CommerceTasksView.tsx:143`, `CheckRequestListView.tsx:74`, `HrAttendanceView.tsx:257`, `HrLeaveApprovalView.tsx:265`, `HrLeaveTeamView.tsx:79`, `HrMissionApprovalView.tsx:161`, `HrMissionTeamView.tsx:79`, `HrMyAttendanceView.tsx:241,983,1080`, `HrTrafficReportView.tsx:292`, `HrPersonnelTrafficReportView.tsx:158`, `ProductionBomListView.tsx:154`, `ProductionBomDetailView.tsx:87`, `ProductionBomChangeListView.tsx:131`, `ProductionBomChangeDetailView.tsx:130` |
| `shared` | 9 | 9 | `BlogEditForm.tsx:81`, `BlogListView.tsx:83`, and the seven inventory views (`:136,127,209,110,262,176,135`) |
| `messaging` | **0** | **0** | **none** (F-724-07) |

Verified on four files by direct read that the version really is in the effect dependency array
(`HrLeaveApprovalView.tsx:290` → `[…, inboxVersion]`; `CoreAnnouncements.tsx:190` →
`[page, management, realtimeVersion]`; `CoreHomeMetrics.tsx:104` → `[enabled, realtimeVersion]`;
`CommercePurchaseDetailView.tsx:392` → `[…, inboxVersion]`). The remaining 26 files were checked by
the consumer-audit pass, which reported the exact dep line for each.

### 7.2 Freshness model per surface

| Surface | Initial | Event-driven | Polling | Focus / visibility / online listener | Behaviour if the socket is dead |
|---|---|---|---|---|---|
| Bell badge + panel | `getUnreadCount()` + list on open (`CoreNotificationBell.tsx:80-98,110-121`) | version dep on both effects (`:89,98,103-110`) | **yes, 60 s** (`POLL_INTERVAL_MS = 60_000`, `:45,94-96`) | none | **self-heals within 60 s** — the only surface with a poll |
| Notifications page | fetch on mount | version dep (`CoreNotificationsView.tsx:84`) | none | none | stale until navigation/reload |
| Dashboard notifications tab | `listNotifications({limit:5})` | version dep (`CoreDashboardWidgets.tsx:185-186`) | none | none | stale |
| Communications chip | **not rendered until its tab body has mounted at least once** (`CoreCommunicationsCenter.tsx:71,88` — `count !== undefined`), because the body mounts lazily (`:33-35,101-106`) | indirect: inherits the body's refresh | none | none | stale; may not exist at all on a fresh dashboard |
| Announcements tab | `listAnnouncements(page, management)` | version dep (`CoreAnnouncements.tsx:184-190`) | none | none | stale |
| Inbox consumers (17 files) | own queue/list read | version dep each | none | none | stale until navigation/reload |
| Shared consumers (9 files) | own register read | version dep each | none | none | stale |
| Messaging thread | `listMessages` + socket subscribe (`CoreMessagesView.tsx:208-226`) | socket frames + `mergeMessages` (`:58-75,175-183`) | none | none | reconnect → re-subscribe + `listMessages({after:anchor})` recovery |
| Home metrics | 5 parallel reads (`CoreHomeMetrics.tsx:73-79`) | `inbox` version only (`:57`) | none | none | stale |

**No `visibilitychange`, `focus` or `online` listener exists anywhere under `apps/web/src`**
(GREP: 0 hits). Switching back to a tab, or regaining the network, therefore does **not** trigger
a resync unless the socket's own reconnect fires. Navigation and reload are the universal
fallbacks — every consumer refetches on mount.

> *Qualified by §14.3 (2026-10-27, second pass): a guarded `visibilitychange` listener now exists in
> `RealtimeProvider.tsx`. The "0 hits" above describe the audit snapshot, and F-724-10 nonetheless
> remains open on its selective-bump question.*

### 7.3 Partial invalidation (one concrete case)

`CommercePurchaseDetailView.tsx` reads eight sections. `inboxVersion` appears in exactly three of
them:

| Effect | Deps include `inboxVersion`? | Line |
|---|---|---|
| document header/summary | **yes** | `:392` |
| payments / payment-plans / quotations | no | `:439` |
| receipts / postings / workflow | no | `:455` |
| returns | no | `:465` |
| assignments / commercial approvals | **yes** | `:476` |
| pending decisions (decision inbox) | **yes** | `:496` |
| groups | no | `:511` |
| status events / timeline / history | no | `:541` |

So an approval arriving while the page is open refreshes the header, the approval lists and the
decision callout — but a status change that alters *payments*, *postings*, *returns* or the
*history tab* leaves those sections showing pre-event data until the section's own action token is
bumped or the page is remounted (F-724-09). The section loaders themselves are correctly
authorized and keep last-good data on failure (`:401-427`); this is a freshness gap, not a data
leak.

### 7.4 Unread-count consistency — the core inconsistency

Five surfaces display an unread figure, and they do **not** share one definition:

| Surface | Source of the number | Authoritative? | Tested? |
|---|---|---|---|
| Bell badge | `getUnreadCount()` → `GET /notifications/unread-count` (`CoreNotificationBell.tsx:80-82`), polled every 60 s, formatted by `formatUnreadBadge` (`:189`) | **yes** — the server aggregate | `CoreNotificationBell.spec.tsx`, `.realtime.spec.tsx:165-189` |
| Notifications tab badge inside the card | `items.filter(isUnread).length` over `limit: 5` (`CoreDashboardWidgets.tsx:170,195,202`) | no — a slice of the newest five | none |
| «اعلان‌های شخصی» chip in the communications centre | the same slice, reported upward (`CoreCommunicationsCenter.tsx:53-57,71,88-95`) | no | **none** (`CommunicationsCenterWidget` has no spec asserting a value) |
| «اطلاعیه‌های سازمانی» chip | `data.items.filter(item => !item.readAt).length` over a `pageSize = 10` page (`CoreAnnouncements.tsx:194-196`) — while the **same response already contains `unread: total - read`** (`announcement.service.ts:316,340`) | no — ignores an authoritative field it was handed | none |
| Home metrics | `unreadNotifications` = authoritative count (`CoreHomeMetrics.tsx:89-90`) but `unreadAnnouncements` = local page filter (`:91-94`) | mixed | `CoreDashboard.spec.tsx` (mocked) |

Three consequences follow, and they are separate findings:

1. **Above five unread, the chip and the bell can disagree about a fact they both claim to
   report** (F-724-04). The bell polls; the chip only moves when its body re-reads. Even with a
   healthy socket, a user who never opens the notifications tab sees no chip at all — the chip is
   only rendered once its body has mounted (`CoreCommunicationsCenter.tsx:71,88`) — and then sees
   a number capped by the page size.
2. **RETRACTED (§13.1).** The claim that the announcements chip "discards an authoritative
   aggregate that is already in the response" is withdrawn: the response the chip reads carries
   no `unread` field at all (`announcement.service.ts:75`). The `unread: total - read` cited here
   belongs to the read report of ONE announcement, where it counts *other users'* read states —
   a publisher metric, not the caller's unread count.
3. **The 99-cap divergence recorded as an open sub-question under D-722-5 still stands**: the bell
   renders `formatUnreadBadge(...)` (cap `99+`) while the chip renders the exact figure with
   `toPersianDigits` (`CoreCommunicationsCenter.tsx:93`). Above 99 unread the two surfaces agree on
   the fact and differ in the string. This audit does not resolve it; it confirms the question is
   still live and shows it applies to **both** chips (notifications and announcements).

> Relationship to the recorded decision. **D-722-5 = Option A** (chip must read the true total
> unread aggregate, the same one the bell uses) is recorded in
> `docs/reports/PHASE-7.23-REALTIME-REMEDIATION-PLAN.md`, and **R-723-01 remains
> `PLANNED — NOT AUTHORIZED FOR IMPLEMENTATION`**. Nothing in this audit authorises it. What this
> audit adds is scope evidence: the defect is not only the notifications chip (page-local) — the
> **announcements** chip has the identical defect, and its authoritative value is already in the
> payload. Any future authorisation naming R-723-01 should be read as *not* covering the
> announcements chip unless it says so.

### 7.5 Convergence matrix — how each surface recovers

| Situation | Bell | Notifications page / dashboard tab | Inbox & shared consumers | Messaging thread |
|---|---|---|---|---|
| Event arrives while open | refresh + toast | refetch | refetch | row appended |
| Event arrives while the tab is hidden (socket alive) | poll ≤60 s + version bump | refetch on the next render (version already bumped) | same | appended; anchor advanced |
| Socket dies silently (half-open) | poll repairs the badge; list stays stale | **stale until nav/reload** | **stale until nav/reload** | no frames; stale until reconnect |
| `onclose` + reconnect | all channels bump + poll | all channels bump (`RealtimeProvider.tsx:214`) | all channels bump | re-subscribe + `listMessages({after:anchor})` |
| Tab regains focus | nothing special (poll continues) | nothing | nothing | nothing |
| Network regained without `onclose` | poll repairs badge | nothing | nothing | nothing |
| Second tab of the same user | both receive every frame (registry keeps per-connection entries, `connection-registry.ts:55-64`) | same | same | same |
| Full reload | re-read everything | re-read | re-read | re-read |

The single structural weakness: **there is no focus/visibility/online resync** and **no polling
outside the bell**, so a socket that dies without firing `onclose` produces an indefinitely stale
UI on every surface except the bell badge.

---

## 8. Test coverage and evidence levels

**Nothing in this section was executed.** The tiers below are "test exists" and "test inspected";
no row is "test executed". Counts are `it(` occurrences per file (GREP), and the quoted test names
were read from the files, not inferred.

### 8.1 Inventory by evidence level

| Level | Files | `it()` | Representative assertions |
|---|---|---|---|
| Unit — fan-out registry | `apps/api/src/messaging/connection-registry.spec.ts` | 25 | one frame carries event+payload (`:202`); fans out across users and their connections (`:217`); delivers once per socket when a user is listed twice (`:232`); skips users with no connection (`:241`); returns 0 when nobody is connected (`:249`); reaps a closed connection (`:253`); drops a throwing socket and keeps delivering (`:279`); 0 on unserialisable payload (`:296`); serialises once (`:309`); no-op on empty audience (`:321`) |
| Unit — mapping / dedupe (client) | `apps/web/src/components/providers/__tests__/RealtimeProvider.spec.tsx` | 8 | `notification.created` bumps `inbox` **and** `notifications`, never `announcements` (`:132`); unknown event invalidates nothing (`:143`); same id twice bumps once (`:153`); a second transition on the same row bumps again (`:168`); second transition on the same request (`:188`); same id under a different `kind` (`:197`); numeric status in the key (`:206`); the 60 s window expires (`:215`) |
| Gateway — auth / fan-out | `apps/api/src/messaging/messaging.gateway.spec.ts` | 47 | valid token registers and announces readiness (`:191`); identity+tenant from claims with **no Core read** (`:212`); distinct `connectionId` per socket (`:229`); presence after register (`:242`); 4401 on failed verification (`:313`); generic reason to the client (`:336`); 4401 when the account is gone (`:356`); 4401 on stale token version (`:371`); 4401 when the DB read fails (`:388`); no tenant or credential in the ready frame (`:399`); offline only on the last connection (`:422,432`); validation refuses unknown properties (`:534`); good frame still served after a bad one (`:549`) |
| Publisher / recipient resolution | `check-request-fanout` 10, `attendance-fanout` 12, `leave-fanout` 3, `mission-fanout` 3, `bom-change-fanout` 5, `inventory-realtime` 5, `commerce-gateways` 11, `notification.service.spec` 29 | 78 | `request.created` / `request.status_changed` audiences and actor exclusion; permission-audience fan-out; tenant assertions; Commerce's direct-notification boundary |
| AMQP publisher | `apps/api/src/notifications/notification.publisher.spec.ts` | 13 | unconfigured broker reported as **failure** (`:134-145`); `auditDispatch` retry row on reject/timeout (`:147-168`) |
| Consumer / refetch integration (web) | `CoreNotificationBell.realtime` 6, `CoreNotificationsView.realtime` 6, `CoreAnnouncements.realtime` 1, `BlogListView.realtime` 5, `BlogEditForm.realtime` 2, `InventoryStockView.realtime` 4, `CheckRequestListView.realtime` 6, `hr-realtime` 18, `production-realtime` 4, `HrPersonnelTrafficReportView.realtime` 4, `messaging-socket` 43 | 99 | a frame re-reads the component's own endpoint and swaps rows without a reload; an unrelated event does **not** refetch (`BlogListView.realtime.spec.tsx:233`); client-side message merge/dedupe |
| End-to-end | `apps/api/test/messaging.e2e-spec.ts` (real socket, `:191`), `apps/api/test/hr-runtime.e2e-spec.ts` (`WsAdapter`, `:182`) | — | real handshake and real frames — **needs a live server + database**, so not executed here |
| Live multi-instance / reconnect / recovery | **none** | 0 | see gaps (d), (h) |

### 8.2 What is genuinely well covered

Recipient resolution and the registry contract are the strongest parts of this system's tests: the
25 registry tests exercise multi-tab delivery, per-socket dedupe, reaping, serialisation-once and
non-fatal write failures; the 47 gateway tests cover both trust levels, every 4401 path found,
validation and multi-connection presence. Client-side replay dedupe is covered by 8 named tests,
including the exact "a second transition must still land" case the replay key was built for.

### 8.3 Coverage gaps (each with the check that produced it)

| # | Question | Verdict |
|---|---|---|
| a | `publishToUsers` payload shape and duplicate-user dedupe | **COVERED** — `connection-registry.spec.ts:202,232,309` |
| b | Cross-user isolation (A's frame must never reach B) | **COVERED BY IMPLICATION** — the frame counts at `:217,241` fail if a non-addressed socket receives anything; there is no dedicated adversarial test |
| c | Handshake rejection for missing / invalid / expired token | **PARTIALLY COVERED** — failed verification `:313`, stale version `:371`, deleted account `:356`, DB failure `:388`; the no-token case was reported by the inventory pass but not confirmed by test name |
| d | Reconnect backfills / replays missed events | **NO TEST FOUND** — no test name in `RealtimeProvider.spec.tsx` mentions reconnect, and the provider deliberately replays nothing (`RealtimeProvider.tsx:27-29`) |
| e | Frontend dedupe key collisions | **COVERED** — 6 of the 8 provider tests are dedupe cases |
| f | Reconnect bumps **all** channels | **NO TEST FOUND** — `bump(ALL_CHANNELS)` (`RealtimeProvider.tsx:214`) is untested |
| g | Multiple tabs of the same user | **COVERED at the registry** (`connection-registry.spec.ts:96-108`) — not covered end-to-end through the gateway |
| h | More than one API instance / process-local fan-out | **NO TEST FOUND** — `hr-audit-outbox-relay.spec.ts:19` mentions two instances, but that is the outbox relay, not socket fan-out |
| i | Publisher failure and zero-recipient observability | **NO TEST FOUND for observability** — the return value is asserted (`:249,321`) and the log calls are silenced in the spec (`:59-60`); nothing asserts a metric or health signal |
| j | Unread consistency between bell and communications chip | **NO TEST FOUND** — no spec renders `CommunicationsCenterWidget` (GREP over `apps/web/src`); `CoreNotificationBell.realtime.spec.tsx:165-189` covers the bell side only |

### 8.4 Live harnesses already in the tree (mutation risk — do NOT run without authorisation)

`apps/web/hr-realtime-live-e2e.mjs`, `apps/web/p76-attendance-realtime-live-e2e.mjs`,
`apps/web/phase73-purchase-live-e2e.mjs`, `apps/web/phase74-mission-live-e2e.mjs` and
`apps/web/production-bom-change-live-e2e.mjs` are live scripts that assert frames by event name
(`p76-…:837,956`; `phase73-…:1954`; `phase74-…:847-848`). They drive real UI actions and therefore
**create business records**. They are the right instruments for §10 — after authorisation, not
before.

---

## 9. Ranked findings and proposed minimal remediations

### 9.1 Ranking

**No `P0` finding is confirmed.** Static inspection found no cross-tenant or cross-user delivery
path, no credential disclosed in a frame, and no unauthorized consumer read: every consumer
refetches through its own guarded route (§6.2, §7.1). Any claim of a P0 would require evidence this
phase did not produce.

| Rank | ID | Sev | Finding (short) | User-visible impact | Evidence class | Smallest safe remediation | Depends on / risk | Owner approval |
|---|---|---|---|---|---|---|---|---|
| 1 | F-724-01 | P1 | Fan-out is process-local; one instance by configuration | none today; with a restart or a second instance, updates stop arriving until reconnect | static | keep `instances: 1` explicit and documented, or add a broker-backed `ConnectionRegistryPort` implementation | the port exists (`connection-registry.ts:26-38`); the broker path has cost and a new failure mode | **yes** |
| 2 | F-724-02 | P1 | No heartbeat / stale-connection detection; `onerror` ignored | a half-open socket shows "connected" but delivers nothing, indefinitely | static | server ping/pong on an interval + terminate on missed pongs; client `onerror` → reconnect | one file each side; risk of flapping if the interval is too aggressive | **yes** |
| 3 | F-724-03 | P1 | `mission.*` published to AMQP with no consumer | a mission decision never creates a Notification-Centre row, bell increment or toast; only the live queue refreshes | static | either a Core consumer for `mission.*` **or** call `createForUser` directly (the Commerce precedent, `commerce-notification.gateway.ts:136-174`) | the second option is far smaller; risk: `HrNotificationGateway` is pinned by boundary specs | **yes** |
| 4 | F-724-04 | P2 | Bell (authoritative aggregate) vs communications chip (page slice) | two numbers for "unread" on one screen; chip can under-report and can be absent | static | the **already recorded** D-722-5 / R-723-01 change (chip reads `GET /notifications/unread-count`) | already planned; **not authorised** | **yes** |
| 5 | F-724-19 **RETRACTED (§13.1)** | — | ~~Announcements chip ignores `unread` that is already in `/announcements` response~~ — the list response carries no `unread` field | announcements chip under-reports (page of 10) | static | use `data.unread` instead of filtering `data.items` (`CoreAnnouncements.tsx:194-196` → `announcement.service.ts:316,340`) | one line; needs the D-722-5-style decision extended to announcements | **yes** |
| 6 | F-724-05 | P2 | `message.read` invalidates no channel | home-inbox messaging unread stays stale after reading elsewhere | static wiring gap; visible duration = H-724-01 | map `message.read` → `inbox` (one map entry) **or** leave it and accept staleness | a bump per read can be chatty; dedupe keys do not cover `message.read` (no `id` field) | **yes** |
| 7 | F-724-16 | P2→P1 if scaled | `isOnline` is per-instance | with 2 instances, a live viewer is treated as offline and gets a duplicate notification | static | same remediation as F-724-01 (shared presence) | — | **yes** |
| 8 | F-724-06 | P2 | No socket eviction on token revocation | a revoked token keeps receiving frames until the tab closes | static | add `closeUser(userId)`/`closeAll()` to the port and call it from the revocation feed | touches the port + feed; revocation is an auth-critical path | **yes** |
| 9 | F-724-09 | P2 | Commerce detail refreshes 3 of 8 sections | payments/returns/history can show pre-decision data | static | add `inboxVersion` to the four remaining effect dep lists | risk of extra reads on every decision frame | **yes** |
| 10 | F-724-10 | P2 | Reconnect bumps all 5 channels | a network blip refetches every mounted consumer at once | static | bump only channels with live subscribers, or stagger after reconnect | the provider does not track subscriptions today; adding that is a design change | **yes** |
| 11 | F-724-08 | P2 | Delivered counts discarded; no metric | silent loss is invisible to operators | static | aggregate the returned count into a log/health counter at the registry | needs a metrics sink decision | **yes** |
| 12 | F-724-12 | P2 | `GROUPS` announcement fans out to nobody | a publisher sees "published", no recipient's UI moves | static | surface `resolvable:false` in the publish response/UI | a product decision, not a code-only change | **yes** |
| 13 | F-724-17 | P2 | Registry has no tenant parameter | one line of defence; a future producer bug would be delivered silently | static | add an optional `tenantId` to `publishToUsers` and filter by registered tenant | changes a widely-used port signature | **yes** |
| 14 | F-724-11 | P2 | Token in the URL query | possible logging of a live credential | static; exposure unverified (H-724-04) | one-time WS ticket (short-lived, single-use) minted over HTTP | new endpoint + state; the documented constraint stays | **yes** |
| 15 | F-724-07 | P3 | 2 dead event mappings + 1 dead channel | none directly; misleads every future reader | static | delete `approval.pending`/`reminder.created` entries and the `messaging` channel, or wire them | must not be combined with any behaviour change | **yes** |
| 16 | F-724-18 | P3 | Chip renders only after its tab body has mounted | a fresh dashboard shows no unread chip at all | static | report the count from the fetch the card already performs, or render a placeholder | touches the recorded D-722-5 area — same authorisation | **yes** |
| 17 | F-724-15 | P3 | `useRealtimeStatus` unused | no "connection lost" affordance | static | render a small offline badge when `status !== 'open'` | product decision on placement | **yes** |
| 18 | F-724-13/14/20 | P3 | Snapshot drift; misleading `*gateway.ts` names; unmetered frames | audit/maintenance cost | static | doc note + rename in a separate refactor; throttle `typing.*` | rename needs a large, mechanical diff | **yes** |

### 9.2 What this audit does **not** recommend

* Do not merge F-724-07 (dead mappings) with any behaviour change — deleting a mapping and changing
  a producer in one bundle makes a regression unattributable.
* Do not "fix" F-724-04 by making the chip count locally *more accurately*: the recorded decision
  (Option A) is that the chip must read the **same aggregate the bell uses**, and a better local
  count would still be a second definition.
* Do not implement `R-723-01`, or any item in §9.1, on the strength of this report. The report is
  evidence, not authorisation.

---

## 10. Read-only verification plan for what remains unverified

### 10.1 Static checks still available with no authorisation (recommended before any live run)

| # | Check | Why it matters | Command shape (read-only) |
|---|---|---|---|
| S1 | Trace `MessagingModule` imports per bootstrap (`main.ts`, `core-main.ts`, `cms-main.ts`) | resolves H-724-05: whether every runtime serves the socket at all | `Select-String -Path apps/api/src/*-main.ts,apps/api/src/main.ts -Pattern 'MessagingModule|WsAdapter'` |
| S2 | Enumerate the status graphs of check-request/leave/mission/BOM | resolves H-724-02: can a row return to the same status inside 60 s? | read the enum/DTO files, no execution |
| S3 | Read the installed `ws` version and its default `maxPayload` | completes the "no frame limit" note in §6.3 | read `apps/api/package.json` + the `ws` README in `node_modules` |
| S4 | Confirm whether the announcements editor exposes a `GROUPS` audience | turns F-724-12 from "backend fact" into "user-reachable fact" | read the audience selector in `CoreAnnouncements.tsx` |
| S5 | Diff the two client socket implementations' backoff and 4401 handling | the provider and `messaging-socket.ts` disagree in detail (1 s→30 s vs 1 s→30 s, but different recovery) | already read; a written comparison table is the only missing artefact |

### 10.2 Checks that require a live environment — **NOT VERIFIED — REQUIRES AUTHORIZATION**

Each item below states the exact observation, the artefact to capture, and why it is unsafe today.
None of them was performed.

| # | Verification | Procedure | Artefact | Why it needs authorisation |
|---|---|---|---|---|
| L1 | Recipient-side delivery of `notification.created` | two authenticated browser sessions (two identities); create a notification through the **existing** UI on identity A; observe identity B | frame log + screenshot pair | creating a notification writes a row (persistent data) |
| L2 | Recipient-side delivery of `request.status_changed` | approve an already-seeded pending item; observe the requester's open register | before/after frame counts per event | approves a real business record |
| L3 | Half-open socket detection | block the WebSocket port at the OS firewall (or suspend the NIC) **without** stopping the API; wait 2 min; restore; observe whether the UI recovers | timeline of `status`, refetch counts | changes network state on the host |
| L4 | Reconnect burst size (F-724-10) | with a dashboard and 3 registers open, drop and restore the socket; count requests | HAR/network capture | requires instrumenting a live browser session |
| L5 | Unread convergence (F-724-04 / H-724-01) | seed >5 unread notifications in a **disposable** tenant, then compare bell vs chip | three numbers + screenshot | seeding/marking read mutates data |
| L6 | Two-instance fan-out (F-724-01/16) | start a second API instance on another port, connect a browser to each, publish from one | frame trace | starts a service; explicitly forbidden here |
| L7 | `?token=` in access logs (H-724-04) | inspect the dev access-log format only | log sample with the token redacted | touches log artefacts; must be redacted before quoting |
| L8 | Revocation while connected (F-724-06) | revoke a session's token, then watch whether its socket keeps receiving frames | frame timeline | mutates auth state (token version) |

---

## 11. Explicit list of actions NOT performed

1. No application file was modified — API, web, Prisma schema, migrations, seeds, configs, env
   files, `package.json`, lockfiles, Docker/PM2 files: **none**.
2. No file was created other than this report; no existing file was overwritten, renamed or
   deleted; no WIP was stashed, cleaned or reset.
3. No Git write command was run: no `add`, `commit`, `push`, `stash`, `reset`, `checkout`, `clean`,
   `switch`, `tag`, `merge`, `rebase`, `worktree`.
4. No test, build, lint, typecheck or script was executed — not `jest`, `vitest`, `next build`, and
   not one of the `apps/web/*.mjs` live harnesses.
5. No service was started, stopped, restarted or reconfigured; no PM2 process was touched; no
   container was started or paused.
6. No database write of any kind: no migrations, no seeds, no probes, no "temporary" rows; the
   Phase 7.14 probe data, Phase 7.19 permanent demo records, Audit/outbox history, and the two
   protected ticket comments (`9b034b89-bc38-472e-bf2d-beb58172ae7c`,
   `d36c8665-7214-4bad-a1ec-1a42ca5d35f6`) were never read, written or referenced in a mutation.
7. No file under `E:\ERP`, `publish-work`, backups, or any PM2 output directory was opened.
8. No secret, token, password, connection string or personal datum was reproduced in this report.
   Identity and tenant values appear only as field names.
9. No repair, refactor, "while I was here" cleanup, or documentation edit outside this new file.
10. No decision recorded in `PHASE-7.23-REALTIME-REMEDIATION-PLAN.md` was altered, reinterpreted or
    implemented — in particular **D-722-5 = Option A** stays *recorded*, and **R-723-01** stays
    `PLANNED — NOT AUTHORIZED FOR IMPLEMENTATION`.

---

## 12. Recommended next phase and the exact approvals required

### 12.1 Recommendation

**Phase 7.25 should be an authorisation-and-bundle-naming phase, not an implementation phase.**
The audit found three P1 items that are cheap to bound and expensive to discover in production, and
a set of P2 items that are local and low-risk. They should be authorised in bundles small enough
that a regression is attributable to one change.

### 12.2 Bundles (proposed; none is authorised by this report)

| Bundle | Contents (finding IDs) | Files it would touch | Risk |
|---|---|---|---|
| **B-724-1 — Unread truth** — *implemented 2026-10-27 for its notifications half, §13.2* | F-724-04 (R-723-01, Option A), ~~F-724-19~~ (retracted, §13.1), F-724-18, plus the **99-cap ruling** (ruled cap-identical) | `CoreCommunicationsCenter.tsx`, `CoreDashboardWidgets.tsx`, `CoreAnnouncements.tsx`, `notifications-api.ts` (read-only use) | low; UI-only, no endpoint change |
| **B-724-2 — Liveness** | F-724-02, F-724-10, F-724-15 — *implemented 2026-10-27 under the label `B-724-3`; files touched are listed in §14.2–§14.4, and the label discrepancy is recorded in §14.1* | `messaging.gateway.ts`, `RealtimeProvider.tsx` | medium; a bad interval causes flapping |
| **B-724-3 — Mission delivery** | F-724-03 | `hr-notification.gateway.ts` (+ module wiring) or a new Core consumer | medium; boundary specs pin this file |
| **B-724-4 — Credential lifecycle** | F-724-06, F-724-11 | `connection-registry.ts`, `platform/auth/token-revocation*`, gateway + client URL builder | high; auth-critical |
| **B-724-5 — Freshness gaps** | F-724-05, F-724-09 | `RealtimeProvider.tsx` (one map entry), `CommercePurchaseDetailView.tsx` | low |
| **B-724-6 — Defence in depth** | F-724-17, F-724-08 | `connection-registry.ts` + every caller's signature | medium; wide mechanical diff |
| **B-724-7 — Hygiene** | F-724-07, F-724-13, F-724-14, F-724-20, F-724-12 | `RealtimeProvider.tsx` (map), docs, naming refactor, `announcement.service.ts` | low, but the rename is large |
| **B-724-8 — Live evidence** | L1–L8 (§10.2) | none (observation only) | needs a disposable tenant and a maintenance window |

### 12.3 Exact approvals required before any implementation

> **Recorded afterwards (2026-10-27).** **A-724-1** was granted for **B-724-1** — with the 99-cap
> question resolved (the chip caps identically) — and **A-724-5** for **B-724-5**; both landed as
> described in §13, together with the retraction of F-724-19. Every other approval below is still
> outstanding.

Each must be an explicit written statement; "go ahead" without a bundle name is not enough.

1. **A-724-1** — authorise **B-724-1**, and rule on the **99-cap rendering question** (cap-identical
   or accept-exact-in-writing) that D-722-5 left open. Without this ruling B-724-1 cannot land.
2. **A-724-2** — authorise **B-724-2** and name the heartbeat interval + missed-pong threshold.
3. **A-724-3** — authorise **B-724-3** *and choose* between a Core AMQP consumer and direct
   `createForUser` (the second is smaller).
4. **A-724-4** — authorise **B-724-4**, granting access to the revocation feed and socket eviction.
5. **A-724-5** — authorise **B-724-5**.
6. **A-724-6** — authorise **B-724-6** (signature change across producers).
7. **A-724-7** — authorise **B-724-7**, and decide whether the `*gateway.ts` rename happens at all.
8. **A-724-8** — authorise **B-724-8** with a named disposable tenant, a maintenance window, and an
   explicit statement of which records may be created and how they are disposed of.

Until then: **no code change, no test run that writes, no service change, and no implementation of
`R-723-01`.**

### 12.4 Stop condition

This phase ends with the delivery of this report. Phase 7.25 must not begin, and nothing in §9.1 may
be implemented, until at least `A-724-1`…`A-724-8` are answered in writing — individually, not as a
batch "approved".

---

## Appendix A — Evidence index (how each conclusion was reached)

| Conclusion | Method | Where the evidence lives |
|---|---|---|
| One gateway, one registry | `@WebSocketGateway`/`publishToUsers` GREP across `apps/`, excluding `dist`/`generated` | §1.1, §3.1 |
| 20 production fan-out call sites | `Select-String 'publishToUsers?\('` over non-spec `.ts` (22 hits incl. the port + implementation) | §4.A |
| 11 produced event names | literal-name count per event across `apps/api/src` | §4.A |
| 2 names with no producer | same count = 0 for `approval.pending`, `reminder.created` | §4.A E12/E13 |
| 1 channel with no consumer | 32 `useRealtimeVersion(` call sites enumerated; none uses `'messaging'` | §7.1 |
| Snapshot drift | `Select-String -SimpleMatch` token counts in `ERP_Complete_v1.xml` | §2.3 |
| Test inventory | `it(` counts per realtime-related spec + test-name extraction for the two largest specs | §8.1 |
| Unread divergence | direct read of the bell, the chip, the notifications body, the announcements body and the two endpoints | §7.4 |
| No heartbeat | `ping|pong|heartbeat` over the four realtime files, with the `typing` false positives identified | §5.1 F-724-02 |
| No focus/online resync | `visibilitychange|addEventListener('focus'|onLine` over `apps/web/src` | §7.2 |

## Appendix B — Ambiguities this audit could not close

1. **Which runtime serves the socket.** `messaging.gateway.ts` is registered through the messaging
   module; whether `main.ts`, `core-main.ts` and `cms-main.ts` all import it was not traced
   (H-724-05, S1).
2. **Whether `ws` caps frame size by default here** (UNKNOWN; S3).
3. **Whether the announcements editor offers a `GROUPS` audience to a real publisher** (S4).
4. **Whether any proxy logs the token query string** (H-724-04, L7).
5. **The live behaviour of every flow in §4** — all eleven are statically wired; none was observed
   on this HEAD. The Phase 7.19 captures prove these flows *can* work, not that they *do* today.

### 5.3 Supplementary findings recorded while auditing §6–§7

| ID | Finding | Evidence | Class |
|---|---|---|---|
| F-724-18 | The communications-centre chip is not rendered at all until its tab body has mounted at least once, because the body mounts lazily and the count is reported upward by that body | `CoreCommunicationsCenter.tsx:71,88` (`count !== undefined`) with lazy mounting at `:33-35,101-106` | P3 |
| ~~F-724-19~~ **RETRACTED (§13.1)** | ~~The announcements chip recomputes "unread" from a 10-row page while the same response carries `unread: total - read`~~ — that field is the read report of one announcement (`announcement.controller.ts:56`); `GET /announcements` returns none (`announcement.service.ts:75`) | `CoreAnnouncements.tsx:194-196` vs `announcement.service.ts:316,340` | P2 |
| F-724-20 | Only `message.send` is throttled (30/10 s per connection); `conversation.subscribe`, `message.read` and `typing.*` are unmetered, and no frame-size cap is configured in this repository | `messaging.gateway.ts:46-48,217-233`; no `maxPayload` in the repo | P3 |

---

## 13. Amendment — owner-authorised implementation pass (2026-10-27)

Everything above is the audit as written. This section records what the owner authorised
afterwards, what landed, and the one finding this pass **retracts**. The audit itself was — and
remains — read-only: no live socket, tenant, browser session or database was used by any of the
work below either.

### 13.1 F-724-19 — RETRACTED

The finding claimed that the announcements chip "recomputes unread from a 10-row page while the
same response carries `unread: total - read`". That is wrong twice, and the second error explains
the first:

1. The endpoint the chip consumes — `GET /announcements` → `announcement.service.ts:38-77` —
   returns `{ items, total, page, pageSize }` with the caller's own `readAt` per item (`:75`).
   It carries **no** `unread` field.
2. The `unread: total - read` field (`:281`, `:316`, `:340`) belongs to the **read report of one
   announcement** (`GET /announcements/:id/read-report`, `announcement.controller.ts:56`), where
   `total` is that notice's audience and `read` counts **other users'** read states. `unread`
   there is a publisher-side metric about recipients, not the caller's unread count; adopting it
   for a caller-facing chip would have published a different fact under the same label.

So `CoreAnnouncements.tsx:194-196` is page-local **not** because an authoritative aggregate was
left unused, but because the response the chip reads has none to use. The "cheapest possible fix
in the whole report" characterisation (§5.2) and the rank-5 remediation row (§9) are therefore
withdrawn, and the announcements half of **B-724-1** was **not** implemented: the announcements
chip still reports upward whatever its body fetched.

The `announcement.service.ts:316,340` citation inside **F-724-04**'s evidence list carries the
same defect and is withdrawn with it; the notifications half of F-724-04 stands, and is fixed
below.

### 13.2 B-724-1 (notifications half) — IMPLEMENTED

* `CoreCommunicationsCenter.tsx`: the personal-notifications chip now reads
  `GET /notifications/unread-count` — the same caller-scoped aggregate the bell reads — on the
  bell's cadence (60 s) and again whenever the `notifications` channel version bumps, instead of
  the count its lazily mounted body used to report upward. The A-724-1 ruling was applied
  **cap-identical**: the chip formats through the bell's own `formatUnreadBadge`, so it renders
  nothing at zero and caps at `99+`; it keeps its own Persian-digit rendering (only the cap was
  ruled), and shows a placeholder — never a false zero — while the first answer is in flight.
  The read is gated exactly like the dashboard's metric strip (`isAuthenticated` **and**
  `hasLocalSession`), so a signed-out dashboard issues no count request at all.
* `CoreDashboardWidgets.tsx`: `NotificationsBody` no longer derives an unread count from the five
  rows it loads, no longer reports one upward, and the card-level badge that duplicated the chip
  is gone. Per-row read state is untouched: the dot still comes from the real `readAt`.
* **F-724-18** is closed by the same change — the chip exists before its body has ever mounted.

### 13.3 B-724-5 — IMPLEMENTED

* `RealtimeProvider.tsx`: `message.read` → `inbox` (one map entry) — **not** `messaging`, which
  has no consumer anywhere (F-724-07) while the chat surfaces use their own `messaging-socket`
  transport. F-724-05's wiring gap is closed for the home-inbox unread source.
* `CommercePurchaseDetailView.tsx`: `inboxVersion` added to the four effect dependency arrays
  that were missing it (payments/plans/quotations, receipts/postings/workflow, returns, and the
  commercial groups read). F-724-09 is closed; no read was added — only the dependency — so the
  only new traffic is a re-read of a section after a decision frame the screen already receives.

### 13.4 Evidence added by this pass

| Artefact | What it pins |
|---|---|
| `apps/web/src/components/core/__tests__/CoreCommunicationsCenter.unread.spec.tsx` | aggregate-not-page, the `99+` cap, no chip at zero, the placeholder in flight, the failure policy, the re-read on a channel bump, "rows on screen do not move the chip", and the no-session gate |
| `apps/web/src/components/commerce/__tests__/CommercePurchaseDetailView.realtime.spec.tsx` | each of the four `inboxVersion` dependencies re-arms its section read on a bump |
| re-run of the surrounding existing suites | `core`, `providers`, `commerce` and `production` component specs — green |

### 13.5 Still not established (unchanged by this pass)

No live evidence was produced: L1–L8 (§10.2) remain unobserved, and both behaviours above are
proved **statically and by component test** only. F-724-01, -02, -03, -06, -07, -08, -10, -11,
-12, -13, -14, -15, -16, -17 and -20 — and bundles **B-724-2, -3, -4, -6, -7, -8 and -9** — are
untouched and still require the §12.3 approvals. `notifications-api.ts` was used read-only, as
that report recorded.

> *Qualified by §14 (2026-10-27, second pass): F-724-02, F-724-10 and F-724-15 have since been
> implemented. Every other ID and bundle named in this paragraph stands as written.*

---

*End of amendment. The audit body above stands as written, except for the retracted F-724-19.*

---

## 14. Amendment — realtime liveness execution record (2026-10-27, second pass)

**This section is documentation, not execution.** Every file, constant, test count and exit code
below was **reported by the implementation run**; none of it was re-run here. While writing this
amendment the tree was inspected **read-only** — file presence, `Select-String` over the named
files, `git status`, and a byte-level newline check — and **no test, build, type-check, linter,
service or database command was executed**. Where a static re-inspection was possible it is marked
as such, and it is limited to *presence and shape*, never to runtime behaviour.

### 14.1 Bundle-label discrepancy (B-724-2 vs B-724-3) — RECORDED, NOT RESOLVED

§12.2 defines **B-724-2 — Liveness** as F-724-02, F-724-10 and F-724-15. The owner-authored
instruction that produced the work recorded in this section named those same three findings
**B-724-3** — a label this report uses for a different bundle, **B-724-3 — Mission delivery**
(F-724-03, §12.2; gate A-724-3, §12.3).

Neither definition is rewritten here, and the collision is not explained away: **the work below is
the substance of this report's bundle B-724-2, delivered under the name "B-724-3"**. Two
consequences follow, and both matter more than the naming:

* **F-724-03 (mission delivery) was not touched.** The audit's B-724-3 remains unimplemented and
  still needs A-724-3, which additionally asks the owner to choose between a Core AMQP consumer and
  direct `createForUser` (§12.3 item 3).
* **Nothing in §9.1 closes by association.** A label that happens to match does not transfer
  approval, and §14.6 lists what stays unestablished.

> *Qualified by §15 (2026-10-27, third pass): F-724-03 has since been reported implemented, and with
> it the owner's selection of the direct `createForUser` option that this bullet's A-724-3 reference
> asks for. The bullet stands as the state at the second pass; the label question it records is
> unchanged and remains an owner records decision.*

**Approval bookkeeping is left to the owner.** §12.3 item 2 (A-724-2) asks for two things: the
bundle's authorisation, and the naming of the heartbeat interval and the missed-pong threshold. The
instruction reported here named both values (§14.2) but under the label B-724-3. This amendment
records the values and the label as reported; it does **not** mark A-724-2 answered and does not
amend the approval list, because whether the register should now read B-724-2 is a records decision
rather than an audit conclusion.

### 14.2 F-724-02 — server-side heartbeat / stale-connection detection — REPORTED IMPLEMENTED

F-724-02 (§5.1, §9.1 rank 2) recorded "No heartbeat / liveness probe on either side, and no eviction
of dead sockets beyond `readyState` checks. A half-open TCP connection keeps `isOpen()` true and
frames vanish."

| Item | As reported by the implementation run |
|---|---|
| Files | `apps/api/src/messaging/messaging.gateway.ts` (modified); `apps/api/src/messaging/messaging.gateway.heartbeat.spec.ts` (new, 379 lines, 15 tests); `apps/api/src/messaging/messaging.gateway.spec.ts` (existing spec expanded, including its socket test double) |
| Timer shape | **one gateway-wide** heartbeat timer, not one per socket |
| Interval | exported `WS_HEARTBEAT_INTERVAL_MS = 30_000` |
| Miss threshold | exported `WS_HEARTBEAT_MISS_LIMIT = 2` — consecutive unanswered probes |
| Detection | per-socket pong tracking; a connection that reaches the threshold is terminated |
| Cleanup | the timer is cleared and the socket listeners are detached on shutdown and on disconnection |
| Teardown ownership | registry and presence cleanup remain delegated to the **existing** close/disconnect path; the probe itself unregisters nothing |
| Reported verification | API messaging Jest: **3 suites, 104 tests passed**; API `tsc --noEmit`: exit **0**; ESLint over the three API files: exit **0** |

**Statically re-inspected at amendment time (read-only).** Both constants are exported at the file's
top (`WS_HEARTBEAT_INTERVAL_MS = 30_000` at `messaging.gateway.ts:62`, `WS_HEARTBEAT_MISS_LIMIT = 2`
at `:74`), the lifecycle hooks exist (`onModuleInit` at `:144`, `onModuleDestroy` at `:152`), the new
spec is present with 15 test sites over 379 lines, and all three files appear in `git status` in the
state reported. That confirms the *presence and shape* of what is claimed — not that a half-open
connection is actually detected.

**Boundary of this change (a scope note, not a defect).** §9.1's rank-2 remediation has two halves:
"server ping/pong on an interval + terminate on missed pongs" **and** "client `onerror` → reconnect".
Only the **server half** is reported implemented. The client half is unchanged, and
`RealtimeProvider.tsx` still sets `onerror` to a no-op with its pre-existing rationale that `onclose`
always follows. **L3** (half-open socket detection, §10.2) — the observation that would exercise this
work against a real half-open flow — remains unperformed, so the finding is implemented and
unit-tested but **not** verified live.

### 14.3 F-724-10 — guarded resynchronization on returning to a visible tab — REPORTED IMPLEMENTED

F-724-10 (§5.1, §9.1 rank 10) recorded that "Reconnect does not resync selectively:
`bump(ALL_CHANNELS)` runs on every open, so all 30 consumer files refetch at once after any network
blip." §7.2 added that **no `visibilitychange`, `focus` or `online` listener existed anywhere under
`apps/web/src`** (0 grep hits).

| Item | As reported by the implementation run |
|---|---|
| Files | `apps/web/src/components/providers/RealtimeProvider.tsx` (modified); `apps/web/src/components/providers/__tests__/RealtimeProvider.spec.tsx` (existing spec expanded — 8 new tests; 17 test sites and 435 lines in total) |
| Trigger | resynchronization after the page has been hidden for **at least 60 seconds** |
| Redundancy guard | no second resynchronization when a reconnect has already repaired freshness |
| Frequency | **one** resynchronization per qualifying return |
| Cleanup | the visibility listener is removed on unmount |
| Unchanged | the existing channel-version architecture and the existing reconnect policy |
| Reported verification | web Jest `src/components/core` + `src/components/providers`: **40 suites, 666 tests passed**; focused B-724-1/B-724-5 regression suites: **8 suites, 109 tests passed**; web `tsc --noEmit`: exit **0**; ESLint: **no new findings** in the changed web files, with two pre-existing findings remaining and the prior version reportedly reproducing the same two |

**Statically re-inspected at amendment time (read-only).** `VISIBILITY_RESYNC_AFTER_MS = 60_000` is
present in the provider, a `document`-level `visibilitychange` listener with a matching removal
cleanup exists there, and the spec contains `visibilitychange` assertions including a
listener-detach case. Presence and shape only.

**Scope note — what this does and does not change about F-724-10.** The finding's own subject — the
**all-channels burst on reconnect** — is **not** remediated. `socket.onopen` still calls
`bump(ALL_CHANNELS)` (`RealtimeProvider.tsx:253`), and §9.1's proposed remediation ("bump only
channels with live subscribers, or stagger after reconnect") is **not** implemented. What was added
is **additive and bounded where the previous behaviour was not**: a tab hidden long enough now
resynchronizes on return, at most once per return, and not at all when a reconnect already did so.
F-724-10 therefore stays **open on its selective-bump question** even though the §7.2 visibility gap
is closed, and **L4** (reconnect burst size, §10.2) remains unperformed — the burst has not been
measured before or after this change. The 8 added cases exercise the visibility path and its
interaction with a reconnect; they do not measure the burst, which is what §8.3 (f) and L4 ask for.

### 14.4 F-724-15 — header connection-status indicator — REPORTED IMPLEMENTED

F-724-15 (§9.1 rank 17) recorded that `useRealtimeStatus` was unused and that "no 'connection lost'
affordance" existed, with the proposed remediation "render a small offline badge when
`status !== 'open'`".

| Item | As reported by the implementation run |
|---|---|
| Files | `apps/web/src/components/core/CoreHeader.tsx` (modified); new focused spec `apps/web/src/components/core/__tests__/CoreHeader.realtime-status.spec.tsx` (94 lines, **6 tests**) |
| Data source | the **existing** `useRealtimeStatus` state — no second socket and no second state machine |
| Presentation | an accessible, unobtrusive, localized status indicator in the header |
| `idle` | visually silent: nothing is rendered when no session holds a socket |
| Reported verification | the header spec is included in the reported passing web core/provider run (40 suites, 666 tests) |

**Statically re-inspected at amendment time (read-only).** Both files are present in `git status` in
the reported state. The spec's 6 cases come from 4 test-site calls — one `it.each` over three states
plus three `it` blocks — which reconciles the "six tests" figure with the file's shape rather than
just repeating it.

**Deviation from the proposed remediation, recorded neutrally.** §9.1 proposed an **offline** badge,
shown when `status !== 'open'`. The implemented indicator surfaces the state whenever it is **not
`idle`** — that is, including `open` — and stays silent only when nothing was attempted. That is a
wider surface than the proposal, so whether it is the wanted product decision, and whether the
placement chosen in the header is the intended one, are owner questions that this amendment records
rather than settles.

### 14.5 Preserved work, and the regression that protects it

The **B-724-1** (notifications half) and **B-724-5** changes recorded in §13.2–§13.3 were intended to
remain intact, and are reported as intact. The implementation run reported a focused regression over
the surfaces those changes touch — `CoreShell`, `CoreNotificationBell` (`.realtime`), the
communications-centre unread spec, `CoreAnnouncements.realtime`, `CoreNotificationsView.realtime`,
`CommercePurchaseDetailView.realtime` and the core navigation spec — as **8 suites, 109 tests
passed**. `RealtimeProvider.tsx` and `CoreHeader.tsx` are shared surfaces, which is why that
regression is reported as a named, focused set rather than as one whole-suite number.

### 14.6 Limits of this amendment — what it does **not** establish

* **No live verification.** No WebSocket acceptance harness, no database mutation and no deliberate
  network interruption was performed by the implementation run, and none is added here. Heartbeat and
  recovery behaviour are therefore **unit/component-tested and statically reviewed, but not newly
  verified end-to-end in a live environment**. L1–L8 (§10.2) remain **unobserved**; L3 and L4 — the
  two that would exercise this pass's own subjects — are specifically unrun.
* **No independent re-execution.** This amendment did not re-run any suite. The pass figures are
  reported numbers, and the only observations made here were file presence, constant values and
  test-site counts.
* **The reported Prettier gate is not treated as valid evidence.** The repository has no root Prettier
  configuration, and an untouched `HEAD` file reportedly fails the same check, so a Prettier result
  says nothing about these changes either way and is not cited as verification.
* **F-724-02, F-724-10 and F-724-15 are implemented; that is not the same as closed.** F-724-10 keeps
  an open sub-question (§14.3), and F-724-15's delivered surface is wider than the proposal (§14.4).
  The rest of §9.1 — F-724-01, -03, -04 (chip half), -05, -06, -07, -08, -09, -11, -12, -13, -14,
  -16, -17, -18, -20 — is untouched, and bundles **B-724-3 (mission delivery), B-724-4, B-724-6,
  B-724-7, B-724-8 and B-724-9** remain unimplemented.
* **B-724-4 remains unauthorised.** Nothing in §14 authorises it, evicts a socket, touches revocation
  state, or grants access to the revocation feed; A-724-4 is unanswered.
* **The stop condition is unchanged.** This is a record, not a phase report: no new inventory, no new
  phase, and §12.4's requirement that the §12.3 gates be answered individually and in writing before
  further implementation still stands.

---

> *Qualified by §15 (2026-10-27, third pass): F-724-03 — and with it the audit's bundle B-724-3 — has
> since been reported implemented. §15 records that pass, its reported suites and the
> live-verification limit that remains; every other ID and bundle named in this paragraph stands as
> written.*

*End of §14. This amendment records reported execution only. Writing it took no test, build, linter,
harness, service or database action, and it modified no file other than this report.*

## 15. Amendment — F-724-03 Mission Delivery Implementation Record

**This section records reported execution; it is not execution performed here.** Every file, test
count and exit code below is **reported by the owner's implementation pass** and is reproduced as
reported. Writing this amendment ran **no** test, build, type-check, linter, harness, service or
database command, and changed no application source, spec, configuration or data file. The only
inspection performed was read-only, and it is stated in §15.7.

### 15.1 Implementation approach — direct calls into the existing notification path (owner-selected)

§9.1 rank 3 offered two ways to close F-724-03 — "either a Core consumer for `mission.*` **or** call
`createForUser` directly (the Commerce precedent, `commerce-notification.gateway.ts:136-174`)" — and
§12.3 item 3 asked the owner to make that choice. **The owner selected the second option.** As
reported, the committed HR mission transitions now call the **existing**
`NotificationService.createForUser`, so a mission decision produces a durable Notification-Centre row
through the service the rest of the platform already uses — including its existing
`notification.created` fan-out to the recipient's own connections. Nothing was added to the transport
surface to achieve it: **no consumer, queue, broker binding, outbox, schema, migration or
dependency**, and the `mission.*` events keep publishing to the broker exactly as before.

| # | File (as reported) | Reported change |
|---|---|---|
| 1 | `apps/api/src/modules/hr/hr-notification.gateway.ts` | modified — the existing gateway gains the recipient-addressing surface (per-recipient creation through the existing notification service, per-kind title/body copy, and a `hr.mission` source reference); its existing publish methods and their message envelope are unchanged |
| 2 | `apps/api/src/modules/hr/mission/mission.service.ts` | modified — submission/resubmission and both policy outcomes (auto-approval, auto-rejection) deliver for the committed transition |
| 3 | `apps/api/src/modules/hr/mission/mission-approval.service.ts` | modified — human decisions (approval, rejection, correction, sequential next approver) deliver for the committed decision |
| 4 | `apps/api/src/modules/hr/mission/mission.service.spec.ts` | existing spec extended — the shared harness reflects the new delivery surface |
| 5 | `apps/api/src/modules/hr/mission/mission-fanout.spec.ts` | existing spec extended — same harness update; its realtime-audience assertions stand |
| 6 | `apps/api/src/modules/hr/hr-notification.gateway.spec.ts` | new — gateway-level contract for the delivery surface |
| 7 | `apps/api/src/modules/hr/mission/mission-notification.spec.ts` | new — the lifecycle paths exercised through the mission services and the gateway |

No file outside that set is reported changed. §12.2's **B-724-3** row anticipated
`hr-notification.gateway.ts` "(+ module wiring)"; the owner reports that **no module wiring change
was needed**, because the HR module already imports the notifications module that exports this
service. The boundary specs that pin that file (§12.2's risk note for B-724-3) are reported green —
see §15.4.

### 15.2 Lifecycle coverage (as reported)

| Lifecycle event | Reported trigger | Recipient |
|---|---|---|
| `mission.submitted` | submission after the durable approval-state transition | resolved approvers for the new instance |
| `mission.resubmitted` | submission when a prior instance exists | resolved approvers for the new instance |
| `mission.approved` | auto-approval, or final human approval | requester |
| `mission.rejected` | auto-rejection, or human rejection | requester, with the applicable reason |
| `mission.correction` | `CORRECTION_REQUIRED` decision | requester, with the applicable reason |
| `mission.next_approver` | sequential mid-flow approval | the next resolved approver |

**Cancellation is deliberately unchanged.** No `mission.cancelled` event exists in the current
contract, so a cancellation produces no durable row and none was invented for it; whether one should
exist remains a product-contract decision (§15.6 item 3). The existing `request.status_changed`
realtime behaviour is reported **preserved** — the live queue refresh works as before, and the
durable row is a **new, additional** outcome rather than a replacement for that frame.

### 15.3 Recipient resolution and safety (as reported)

* **Server-side, tenant-scoped resolution.** Recipients are resolved from the existing mission
  employee IDs through the tenant-scoped employee repository, inside the acting user's tenant. No
  client-supplied identifier becomes a recipient.
* **No invented recipients.** An employee without a linked application user contributes **no**
  recipient, and a transition whose recipient list resolves to nothing produces no row.
* **De-duplication.** Recipient lists are de-duplicated, so one transition cannot produce two rows
  for the same user.
* **Tenant is checked through the existing Core notification path.** The row is written by the same
  notification path the rest of the platform uses, which applies its own tenant check to the
  recipient it addresses.
* **No blanket actor exclusion — deliberately.** An automatic approval or rejection is an outcome
  *about* the requester, who may therefore be the intended recipient of it; the durable row is
  addressed to the resolved recipients without filtering the acting user out. The existing realtime
  status-change frame **keeps** its pre-existing actor-exclusion semantics, unchanged.
* **A notification failure cannot falsify a committed decision.** Delivery failures are logged
  without exposing secrets, and they do not turn a successfully committed mission decision into a
  failure. (The durable row is written for the decision that committed; it is not a prerequisite of
  it.)
* **Reported coverage of the hard cases.** The new specs are reported to cover failed and rolled-back
  writes (no row for a write that did not commit), duplicate prevention, and recipient resolution
  for each path above.

**Not established by this section.** None of the above was re-derived here from a running system; it
is the reported behaviour of the implementation, evidenced by the suites in §15.4. In particular,
"a row is created" is asserted at the service/gateway boundary in-process, **not** observed in a
database.

### 15.4 Reported automated verification

| Suite (as reported) | Reported result |
|---|---|
| `apps/api/src/modules/hr/hr-notification.gateway.spec.ts` | **10/10 passed** |
| `apps/api/src/modules/hr/mission/mission-notification.spec.ts` | **14/14 passed** |
| `apps/api/src/modules/hr/mission/mission.service.spec.ts` | **13/13 passed** |
| `apps/api/src/modules/hr/mission/mission-fanout.spec.ts` | **3/3 passed** |
| `apps/api/src/notifications/notification.service.spec.ts` | **29/29 passed** |
| `apps/api/src/modules/hr/hr-application-boundaries.spec.ts` (boundary gate) | **8/8 passed** |
| `apps/api/src/modules/hr/leave/leave-direct-manager-workflow.spec.ts` | **17/17 passed** |
| `apps/api/src/modules/hr/hr-self-service.spec.ts` | **9/9 passed** |
| `apps/api/src/modules/hr/hr-audit-durability.spec.ts` | **25/25 passed** |
| ESLint over the seven changed files | **exit code 0, no findings** |

**Read those numbers as two different statements, not one green light.**

* The **focused** runs reported for this work total **69 passing tests with no failures**
  (10 + 14 + 13 + 3 + 29 = 69), with the four gate suites above additionally green.
* The **wider** HR run is **not** fully green: it retains **one** failure at
  `apps/api/src/modules/hr/hr-isolation.spec.ts:992`, and the owner reports that **the same failure
  was present in the baseline before F-724-03 was touched** — it concerns pre-existing
  `hr.module.ts` import-order work-in-progress, not this change (§15.6 item 2). "The whole HR suite
  is green" would be an overstatement and is not made here.

Also reported by the same pass: **TypeScript validation** was obtained through `ts-jest` diagnostics
across the changed files rather than through a separate build command; the **API watcher** rebuilt
the git-ignored `apps/api/dist` as part of the existing development workflow; and **no** live
acceptance harness, no database mutation, no manual service start/stop/restart, no migration and no
credential change accompanied it.

**These figures are reported execution evidence, not tests re-run during this documentation
amendment.** Nothing in §15.4 was executed while writing §15, and no claim is made here that any
figure has been independently reproduced. The reported result for the *whole* repository is
**UNKNOWN** to this amendment.

### 15.5 Relationship to the bundle-label discrepancy — preserved, not reopened

§14.1 stands as written. The liveness work recorded there is the substance of this report's
**B-724-2**, delivered under the label "B-724-3"; §12.2's **B-724-3 — Mission delivery** (F-724-03)
is a different bundle. This amendment rewrites no bundle name, resolves no label question, and does
not imply that the approval register has been reconciled.

What §15 adds is a **separate, later fact**: **F-724-03's implementation is reported complete and
automated tests were run for it** (§15.1–§15.4). That is distinct from the liveness changes already
documented in §14 — different findings, different files, different verification. In particular:

* **No approval is inferred for any other bundle.** **B-724-4, B-724-6, B-724-7, B-724-8 and
  B-724-9** remain unimplemented and unauthorised, and §12.3's remaining gates stand exactly as
  written.
* **Phase 7.24 is not closed by this amendment.** It records one delivery inside a report whose
  subject is the realtime layer as a whole; §13.5's and §14.6's unestablished items are otherwise
  unaffected.
* **The approval register is left to the owner.** §12.3 item 3 asked for two things: authorising
  B-724-3, and choosing between the two approaches. The **choice** is recorded in §15.1; whether the
  register should now read **A-724-3 answered** is a records decision, handled here on the same
  principle §14.1 applied to A-724-2.

### 15.6 Outstanding limitations and separate observations

1. **No live proof.** No durable notification row was created for live acceptance, no browser socket
   frame was captured, and the Notification Centre / unread-counter behaviour was not validated end
   to end. F-724-03 is therefore **implemented and automated-test evidenced, but not live
   verified**, and **L1–L8 (§10.2) remain unobserved**.
2. **Pre-existing `hr-isolation.spec.ts:992` failure — reported baseline, not a regression.** The
   failure is reported as having been present **before** this change and as concerning pre-existing
   `hr.module.ts` import-order work-in-progress. It is recorded here as an outstanding *baseline*
   condition; this amendment does not diagnose, fix, or attribute it to F-724-03.
3. **Cancellation notification — open product-contract question.** No `mission.cancelled` event was
   introduced, and none exists in the contract. Whether a cancellation *should* notify anyone is a
   product decision for the owner — not a defect, and not an approved change request.
4. **Sequential-routing observation — unverified, out of scope.** The owner reports that
   `domain/resolveSequentialRouting` treats `order >= stepCount - 1` as the final step, so a two-step
   sequential flow finishes at step 1, and that this was **deliberately left unchanged**, with the
   test fixture shaped around the existing behaviour rather than the behaviour changed. This is
   recorded as an **observation only — not a confirmed defect, not an approved change request, and
   not investigated, measured or modified here.** Deciding whether it is wrong needs its own
   read-only analysis and, if it is, its own authorisation.

**Live acceptance for F-724-03 remains subject to separate authorisation and its own data-write
scope.** Nothing in §15 authorises a durable row to be written against any environment, a tenant to
be used, a window to be taken, or a browser session to be driven.

### 15.7 What this amendment inspected (read-only, and nothing else)

While writing §15 the tree was inspected read-only: `git rev-parse --abbrev-ref HEAD` and
`git log -1`, `git status --porcelain` (whole-tree count, the `docs/` subset, and the seven files
named in §15.1), `Get-Item`/`Get-FileHash` over this report, byte-level newline/BOM counting of this
report, and `Select-String` over this report and the other `docs/*.md` records it cross-references.
No test, build, type-check, linter, harness, service-lifecycle, migration, database or network
command was run. `git status` shows the seven files present exactly as §15.1 describes them — four
tracked-modified (`hr-notification.gateway.ts`, `mission.service.ts`, `mission-approval.service.ts`,
`mission.service.spec.ts`) and three untracked (`hr-notification.gateway.spec.ts`,
`mission-fanout.spec.ts`, `mission-notification.spec.ts`, the middle one being part of the
pre-existing WIP) — and confirms that **no staging, commit, stash, reset, checkout or clean was
performed** by this amendment.

---

*End of §15. This amendment records reported execution only. Writing it took no test, build, linter,
harness, service or database action, and it modified no file other than this report.*

## Document control

| Field | Value |
|---|---|
| Author | Cline (coding agent), Phase 7.24 |
| Role of this document | Evidence and authorisation input — **not** an implementation plan, not a change request, not an approval |
| Files changed by this phase | At audit time: `docs/reports/PHASE-7.24-REALTIME-ASSURANCE-AUDIT.md` (created) — nothing else. **Amended 2026-10-27** (§13): this file, plus the code and specs listed in §13.2–§13.4 | **Amended again 2026-10-27** (§14): this report only — §14 records a separately reported implementation pass over `messaging.gateway.ts`, `RealtimeProvider.tsx` and `CoreHeader.tsx` plus their specs; writing §14 changed none of those files. **Amended again 2026-10-27** (§15): this report only — §15 records a separately reported implementation pass over `hr-notification.gateway.ts`, `mission.service.ts`, `mission-approval.service.ts` and the four HR specs it names; writing §15 changed none of those files, and the report now carries the **F-724-03** execution record. |
| Verification performed | Static inspection only: `git rev-parse`/`status`/`stash list`, `Get-ChildItem`, `Get-Content`, `Select-String` | The §14 amendment repeated that discipline and added no execution of its own: static inspection only (`Get-Content`, `Select-String`, `git status`, byte-level newline check). The §15 amendment repeated that discipline and added no execution of its own: read-only inspection only (`git rev-parse`/`log`/`status`, `Get-Item`, `Get-FileHash`, `Select-String`, byte-level newline/BOM count of this report). |
| Verification NOT performed | Any test, build, service start/stop, database read-through-the-app, network capture, or live run — for the audit itself. The 2026-10-27 amendment (§13) did run the focused component specs it names in §13.4; no live run was added then either | §14 records a reported implementation pass rather than a re-run: its suites were not executed while writing it, and no live WebSocket harness, database mutation or deliberate network interruption was performed by either pass. §15 likewise records a reported pass rather than a re-run: its suites were not executed while writing it, and it adds no live acceptance harness, database mutation, service-lifecycle operation, migration or credential change. |
| Supersedes | Nothing |
| Superseded by | — (amended in place; §13) | — see §14; §15
| Related records | `docs/reports/PHASE-7.23-REALTIME-REMEDIATION-PLAN.md` (D-722-5 = Option A, R-723-01 `PLANNED — NOT AUTHORIZED`); `docs/evidence/phase-7.19/manifest.json` (historical live captures, not current-build evidence) |

*End of Phase 7.24 report. The audit stops here; Phase 7.25 must not begin without the written
approvals listed in §12.3.*