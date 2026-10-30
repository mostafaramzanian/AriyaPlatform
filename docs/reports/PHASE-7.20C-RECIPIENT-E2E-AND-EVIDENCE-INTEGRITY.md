# Phase 7.20C — a real recipient identity, the evidence it produced, and the next audit-consumer step

**Workspace** `E:\Ariya-Dev\` · **Branch** `ui-redesign` (HEAD `6ebdb4cab95fe757caa791705449156e3ca13481`) ·
**Environment** Development only (`localhost:13000` / `localhost:13001`; `ariya-dev-postgres` on 15433) ·
**Runs** A-run 1 `P720C-20261028T053928Z` (terminated — §3.3), A-run 2 `P720C-20261028T054205Z` ·
**Machine-readable result** `docs/evidence/phase-7.20c/recipient-e2e-02.json` (+ `recheck.json`,
`recorded-facts.json`, `evidence-index.json`, `environment-before.json`, `environment-after.json`,
`schedule-status.json`) · **New screenshots** 8 PNG files under `docs/evidence/phase-7.20c/`.

Phase 7.20B closed the live send for the *same* identity and left one row **BLOCKED — no second
authenticatable identity exists**. This phase is authorized to create exactly one, and it does not
merely create it: it proves that a **different** authenticated user received `message.created` over the
real socket and rendered the row with no reload, no POST of its own and no thread re-read of its own —
while leaving the two ticket comments (`9b034b89…`, `d36c8665…`) `KEEP` and untouched.

## Verdict at a glance

| # | Question | Verdict | What that rests on |
| --- | --- | --- | --- |
| A1 | Is the environment Development, and is the sender the same identity as 7.20B? | **PASS** | `/health` 200 on :13001; tenant `tenant-test-1`; actor `super-admin-user`; only `ariya-dev-*` containers in scope (§2) |
| A2 | Was exactly one isolated test identity created through the supported route? | **PASS** | `POST /users` → **201**, `a8cee091-4419-4bef-8ed0-f86acca26ad4`, tenant = the actor's, **0 roles**, **0 permissions**, one-time secret used for one login and never persisted (§3) |
| A3 | Is it a real member of a conversation, and *only* that conversation? | **PASS** | `POST /conversations` → 200 (`9febe12f…`), the recipient's own `GET /conversations` returns exactly that one; the Phase 7.19 thread answers **404** to the same identity (§4) |
| A4 | Did the recipient receive the frame and show the row without a reload? | **PASS** | rows 0 → 1 in the recipient's own browser; `navigation.length` 1 → 1; **0** POSTs and **0** thread GETs after its baseline; `message.created` carrying the same id in its own socket log (§5) |
| A5 | Is anything left behind that should not be? | **PASS, disclosed** | the identity and both conversations are **retained** as documented Development fixtures, because the product exposes no delete route for a user and deletion would need an out-of-band write nobody authorised (§3.4) |
| B1 | Does the manifest hold, and are its records verifiable? | **PASS** | 53 rows parse as UTF-8 with **no BOM**; every evidence path exists; 3 rows appended, no row rewritten (§8) |
| B2 | Does the generated README agree with the manifest? | **PASS** | every manifest record id is printed, no unknown id appears, coverage counts match, every quoted path resolves (§8.3) |
| B3 | Is there new evidence, and is it safe? | **PASS** | 8 new PNGs + 8 JSON artifacts; no credential, token, cookie or auth header in any of them (§8.4) |
| C1 | Has the scheduled Phase 7.15 collection run? | **PENDING** | `nextRunAt 2026-10-28T16:15:00Z` was 39 068 s in the **future** at the observation instant; the schedule is untouched (§9.1) |
| C2 | Is the Audit Consumer change ready to be implemented? | **PREPARED, NOT IMPLEMENTED** | `docs/reports/PHASE-7.17-AUDIT-CONSUMER-IMPLEMENTATION-READINESS.md`, built from the approved 7.11/7.12 design via 7.18A §8; prerequisite 1 is still open (§9.2) |
| C3 | Disposition of the two extra ticket comments | **KEEP — unchanged** | 4 comment rows still present, with the same ids, flags and timestamps as the 7.20B reading (§10) |

**No module is promoted to a blanket `LIVE E2E PASS`.** What is proven is proven for one conversation,
one sender, one newly created recipient and one event type, in Development, on this checkout.


## §0 — Guardrails, as executed

| guardrail | how it was honoured |
| --- | --- |
| work only in `E:\Ariya-Dev`, branch `ui-redesign` | every read and write is inside that tree; `git rev-parse` was run before and after (§11) |
| never touch `E:\ERP`, Production, backups, `publish-work`, production PM2 outputs | only `ariya-dev-*` containers were contacted; the `aria-erp-*` stack appears in `environment-*.json` **only** to show it is a different stack on different ports (5433/80/6379) that was never opened |
| preserve all tracked/untracked WIP; no stage/commit/push/stash/reset/checkout/cleanup | `staged = 0`, `stashes = 0`, HEAD unchanged; the porcelain count moved 897 → **912** (every added entry is a file this phase created; `environment-after.json` recorded 909 at its own earlier instant, before the last harness scripts existed) (§11) |
| do not restart, stop or reconfigure API/web/relay/worker/database services | no service command was issued; `pm2 ariya-api` reports **r31, pid 25264** before and after, and the listening pid on :13001 is **24028** in both `environment-*.json` readings. A watcher-driven app reload *was* observed earlier in the phase and is disclosed in §11.3 rather than hidden |
| do not change product source, schema, migrations, global permissions, existing users or existing credentials | no file under `apps/api/src`, no `prisma/**`, no migration and no existing user row was modified; the one identity created is new and holds no role |
| do not modify the nine historical Audit records, the 7.14 probe, append-only history or any earlier outbox row | read-only `SELECT`s only; the nine were not rescheduled, replayed, acknowledged, retried or deleted; the probe row is present exactly once (§9.1) |
| do not manually invoke, replay or retry historical relay/outbox events | no relay method, no broker command and no schedule trigger was invoked |
| keep the two extra ticket comments untouched (`KEEP`) | still present with the same ids, flags and timestamps (§10) |
| preserve every Phase 7.19 demonstration record | re-read and intact: conversation `396f06c3…` with 2 messages and 3 members; the ticket still has 4 comments (§10) |
| never include passwords, tokens, cookies, session secrets or auth headers in reports, screenshots, logs or manifests | the one-time secret existed only as a process binding; the run-index screenshot and every JSON come from projections that exclude credentials; the manifest's new rows carry none |
| create a second user only in the verified Development tenant, with no global or elevated privileges | tenant `tenant-test-1` (the actor's own), `status = EMPLOYEE`, **0** roles and **0** effective permissions (`GET /rbac`); no permission was widened (§3) |
| remove only the exact new user and run-scoped artifacts if cleanup is safe — otherwise document the blocker | no user and no conversation was deleted; the exact blocker (no supported delete route) and the retained ids are recorded in §3.4 |
| if a safe workflow cannot be established, stop that workstream and document the blocker | Workstream C1 stops at PENDING by design (§9.1); no workstream was silently skipped |

## §1 — What was executed, and with what result

| Command (from `E:\Ariya-Dev`) | Purpose | Result |
| --- | --- | --- |
| `node --check .tmp-720c-recipient.cjs` | syntax gate before a run that creates records | exit `0` |
| `node .tmp-720c-recipient.cjs` (no flags) | prove the harness refuses to write without an explicit opt-in | exits `2` with the refusal line; nothing created |
| `$env:DRY_RUN='1'; node .tmp-720c-recipient.cjs` (twice) | locate the composer and the socket on the live screen **before** anything is created | exit `0`; `{"composerFound":true,"placeholder":"پیام خود را بنویسید...","formFound":true,"submitFound":true,"submitLabel":"ارسال","submitDisabled":true}`, rail rows 1, socket `متصل` |
| `node .tmp-720c-wsprobe.cjs` | is the gateway able to accept a socket *right now*? | exit `0`; one frame — `connection.ready` for `super-admin-user` |
| `ALLOW_CREATE=1 RECIPIENT_SUFFIX=01 node .tmp-720c-recipient.cjs` (detached) | A-run 1 | stopped between its baseline and its send because **its own launcher was killed by the shell timeout**; no message sent; the identity it created is retained and disclosed (§3.3) |
| `ALLOW_CREATE=1 RECIPIENT_SUFFIX=02 node .tmp-720c-recipient.cjs` (detached) | A-run 2 — the run this report is about | log quoted in §5.1; the process exit code was **not captured** because it ran detached (it printed `VERDICT A4 FAIL` for the single harness mis-derivation of §6, and the detached launcher's log line is the record) |
| `node .tmp-720c-recheck.cjs` | re-derive the affected assertion from persisted state (no re-send) | exit `0`; 8 recomputed assertions, all true (§6) |
| `node .tmp-720c-facts.cjs` | read-only facts: this phase's records, the prior conversation, the ticket, the nine | exit `0` |
| `node .tmp-720c-manifest-append.cjs` | append this phase's 3 rows (guarded, backed up) | exit `0`; 50 → 53 rows, no BOM, first row unchanged |
| `node .tmp-720c-patch-renderer.cjs` + two repair scripts | the three renderer corrections of §8.2 | patch exit `0` when already applied; the two repairs are documented in §8.2 |
| `node .tmp-719-render-readme.cjs` | regenerate the README **from** the manifest | exit `0`; printed `292 lines, 26250` (a character count — §8.3) |
| `node .tmp-720c-evidence-index.cjs` | manifest/README reconciliation + index | exit `0` once the report this line lives in exists (§8.3) |
| `node .tmp-720c-envcheck.cjs before` / `after` | runtime identity, ports, containers, git state | exit `0` both times |

Nothing that creates a record was run twice: **one** message was sent through the UI in this phase, and
every other write is one of this phase's own evidence files.

## §2 — A1: the environment, proven rather than assumed

| item | value | source |
| --- | --- | --- |
| repository / branch / HEAD | `E:/Ariya-Dev` · `ui-redesign` · `6ebdb4cab95fe757caa791705449156e3ca13481` | `git rev-parse` (both readings) |
| API under test | `http://localhost:13001/api/v1`, `/health` → **200**, process pid **24028** | `H.api('/health')`; `Get-NetTCPConnection` in `environment-*.json` |
| web under test | `http://localhost:13000`, pid **25876** | same |
| database | `ariya-dev-postgres` (`pgvector/pgvector:pg16`) on **15433**, the only publisher of that port | `docker ps` in `environment-*.json` |
| the other stack | `aria-erp-postgres` 5433, `aria-erp-nginx` 80, `aria-erp-redis` 6379 — **out of scope, never contacted** | same file, `environmentSeparation` |
| tenant | `tenant-test-1` | `Tenant.code` for the actor's `tenantId` |
| actor | `super-admin-user` / `admin@localhost`, `GET /rbac` → 200 with `admin.users.create` **present** | `H.login()` + `summarizeRbac` in the run artifact |
| members of the Phase 7.19 conversation before this phase | `super-admin-user`, `4a257bf5…`, `1e30dd04…`; **2** messages | pre-flight DB read |
| users in the tenant before this phase | **7** | pre-flight DB read |

The `admin.users.create` check is the reason the identity could be created *through the product* instead
of by SQL: the route is gated on a permission the acting administrator already holds, and the tenant
comes from the request context rather than the body (`apps/api/src/users/users.controller.ts:107-117`,
`apps/api/src/users/dto/create-user.dto.ts:4-15`).


## §3 — A2: the one test identity

### 3.1 The record

| field | value |
| --- | --- |
| Route | `POST /api/v1/users` (supported provisioning path — **not** SQL) |
| HTTP status | **201** |
| User id | `a8cee091-4419-4bef-8ed0-f86acca26ad4` |
| Email | `demo-plat-20261028-msg-recipient-02@ariya-dev.local` (run-scoped) |
| Name / marker | `DEMO-PLAT-20261028-MSG-RECIPIENT-02` + `Development test identity (phase 7.20C)` |
| Tenant | `tenant-test-1` — equal to the actor's own tenant (re-derived in `recheck.json`, §6) |
| Status / emailVerified | `EMPLOYEE` / `false` (the product's own default for this route) |
| Roles assigned | **none** — `UserRole` holds no row for this identity |
| Effective permissions | **0** — `GET /rbac` as the recipient answers `{roles: [], permissions: [], highestRole: null}` |
| Credential | the route generated a one-time temporary secret and returned it **once**; it was used for a single `POST /auth/login` and never printed, logged or written to any artifact |
| Authentication proof | `POST /auth/login` → **200**, and the token's `sub` **equals** the created id |

### 3.2 Why no role was granted, and why that is still enough

Messaging has **no role gate at all**: every route is authenticated and scoped to the caller, and the
only authorization boundary is a `ConversationMember` row
(`apps/api/src/messaging/messaging.controller.ts:38-57`; `core/schema.prisma:749-772`). Granting a role
would have widened an existing user's privilege set for no reason, so the identity was left with
zero permissions — which also makes the isolation control in §4.3 a *hard* test rather than a
formality.

### 3.3 A-run 1: an identity created by an attempt that was terminated

A-run 1 (`P720C-20261028T053928Z`) created `afb4698e-16a3-49a8-b3ce-83f349aa378f` and the conversation
`c381a2bc-d341-44a1-891c-03f3b8745d5e`, captured both baselines, and then **stopped**: the launcher that
started it was itself killed by this session's shell timeout, so the harness died between "BASELINE" and
"typing-into-composer". **No message was sent by that attempt** (`c381a2bc…` holds 0 messages).

Its one-time secret was deliberately never persisted, so that identity can no longer authenticate, and no
login was attempted after the failure. Both artifacts are retained and disclosed rather than tidied
away — the run's own half-record is `recipient-e2e-01.json`, its two baselines are in
`messaging-run-01-aborted/`, and the manifest carries a row for it (§8.1). The launcher lesson is in
§11.4: a *detached* run must be started in a command that returns immediately, which is how A-run 2 was
started.

### 3.4 A5: cleanup policy, and what was decided

| question | answer |
| --- | --- |
| Is there a supported removal path for a user? | **No** — `apps/api/src/users/users.controller.ts` exposes `GET/POST/PATCH` on `:id`-shaped paths and avatar routes but **no `DELETE /users/:id`**; the only delete routes are for the caller's own avatar |
| Would removal cascade into demonstration data? | It would: `ConversationMember.user` and `Message` relations cascade (`core/schema.prisma:763-765`), so deleting the identity would destroy the membership row of a conversation this phase must retain |
| Decision | **RETAIN** both identities and both conversations as documented Development fixtures. Nothing was deleted, no constraint was bypassed, and no audit row was touched |
| What a future cleanup would need | an explicit authorisation, the two exact ids, and a supported path — the same standard 7.20B set for the two ticket comments |


## §4 — A3: membership, and the isolation control

### 4.1 The conversation

| field | value |
| --- | --- |
| Route | `POST /api/v1/conversations` → **200** |
| Conversation id | `9febe12f-1a13-4542-a241-5256c800de55` |
| Type / name | `GROUP` / `DEMO-PLAT-20261028-MSG-RECIPIENT-02` |
| Members | `super-admin-user` (creator) + `a8cee091…` (the new identity) — 2 rows |
| Why **not** the 7.19 group | adding a new member to `396f06c3…` would have exposed its two permanent messages to a recipient that never saw them; the product exposes no "add member to an existing conversation" route in any case |

### 4.2 What the recipient can see

| read | result |
| --- | --- |
| `GET /conversations/:id` as the recipient | **200** |
| `GET /conversations?limit=100` as the recipient | **200** with exactly one item — this conversation |
| `GET /conversations/:id` as the sender | **200**, members = both ids |

### 4.3 The negative authorization control

The brief asks for an out-of-scope account as a control and forbids inventing one. This control needs
**no** new account and **no** permission change: it is the *same* authenticated recipient against a
conversation it is **not** a member of.

| control | result | reading |
| --- | --- | --- |
| `GET /conversations/396f06c3…` as the recipient | **404** | the product answers "not found" for a thread the caller is not in — an id from another conversation leaks nothing |
| `GET /conversations/396f06c3…/messages` as the recipient | **404** | the same boundary on the message list |
| `396f06c3…` in the recipient's rail | **absent** | membership, not obscurity: the rail is built from `ConversationMember` rows |


## §5 — A4: the live two-browser run

### 5.1 The run, in its own log lines

```
RUN P720C-20261028T054205Z mode=ALLOW_CREATE=1 — real run actor=super-admin-user
PREFLIGHT health=200 tenant=tenant-test-1 users=8 emailTaken=false adminUsersCreate=true priorConvMessages=2
IDENTITY id=a8cee091-4419-4bef-8ed0-f86acca26ad4 http=201 login=200 roles=0
MEMBERSHIP conv=9febe12f-1a13-4542-a241-5256c800de55 senderGet=200 recipientGet=200 recipientRail=1 controlPrior=404/404 inRail=false
BASELINE rowsA=0 rowsB=0 navA=1 navB=1 socketA=متصل socketB=متصل
STEP typing-into-composer
STEP draft-entered method="page.type (keystroke level)" matches=true
STEP sent-id=830b082c-5311-4093-be4d-17ecc07a34d2 http=201
SEND id=830b082c-5311-4093-be4d-17ecc07a34d2 client=b70df676-3121-4cc1-9b5d-e2ad75b59194 http=201 rowsA=0->1 rowsB=0->1 navA=1 navB=1 postsA=1 postsB=0 getsB=0 framesA=2 framesB=2
VERDICT A4 FAIL — failed checks: identityIsInTheActorsTenant
```

The last line is the harness's own mis-derivation, corrected against persisted state in §6. Everything
before it is the result: **one** POST from the sender's client, **zero** from the recipient's, the
recipient's visible row count moving 0 → 1, and both clients receiving the frame.

### 5.2 The chain, link by link

| step | what happened | how it is checkable |
| --- | --- | --- |
| 1 | the recipient authenticated as **itself** (`POST /auth/login` → 200, `sub` = the created id) | `a2CreateIdentity.loginAsRecipient` |
| 2 | the recipient opened `/admin/messages` in its **own browser process** — own localStorage, own socket — and its rail auto-selected its single conversation | `a4LiveSend.recipientBoot` (`railRowCount: 1`, `selectedRow: DEMO-PLAT-20261028-MSG-RECIPIENT-02`, `socketStatus: متصل`) |
| 3 | the sender clicked **its own** conversation row by visible marker (a real mouse click), typed into `#message-draft` at keystroke level — verified equal to the intended text — and clicked the form's submit button **once** | `senderSelectedRailRow`, `draftEqualsSentText: true`, `draftEntryMethod`, `submitControl` |
| 4 | the composer's own path sent **one** HTTP request; the response carried the persisted message | `sentResponse.status: 201`; the sender's `httpPostsToThread` = 1 |
| 5 | the recipient's socket received `message.created` carrying the **same id** | §5.4 |
| 6 | the recipient's DOM rendered the row — no navigation, and no fetch of its own | rows 0 → 1, `navigationEntries` 1 → 1, `httpPostsToThread` 0, `httpThreadGets` 0, `httpOtherWrites: []` |
| 7 | the row was re-read from Postgres and from the API by **both** sessions | **1** row for the `clientMessageId`, **1** carrying the marker, `total` = 1, `lastMessageAt` **===** the message's `createdAt` |

### 5.3 The record

| field | value |
| --- | --- |
| Message id | `830b082c-5311-4093-be4d-17ecc07a34d2` |
| `clientMessageId` | `b70df676-3121-4cc1-9b5d-e2ad75b59194` (generated by the **UI**, taken from the request the page sent) |
| Sender / conversation | `super-admin-user` / `9febe12f-1a13-4542-a241-5256c800de55` |
| Stored `createdAt` | `2026-10-28T05:42:33.892Z` — identical to the conversation's `lastMessageAt`, because both are written in one transaction |
| HTTP status | **201** |
| In-app notifications created | **0** — both members were **online**, and the product notifies only offline recipients (`MessagingService.announceMessage`), so this is the measured contract, not an absence of evidence |


### 5.4 The frame the recipient's own socket received

```json
{
  "event": "message.created",
  "data": {
    "id": "830b082c-5311-4093-be4d-17ecc07a34d2",
    "conversationId": "9febe12f-1a13-4542-a241-5256c800de55",
    "senderId": "super-admin-user",
    "clientMessageId": "b70df676-3121-4cc1-9b5d-e2ad75b59194",
    "createdAt": "2026-10-28T05:42:33.892Z"
  }
}
```

The recipient's frame log, in order: `connection.ready`, `connection.ready`, `message.read`,
`message.read`, `conversation.updated`, `conversation.updated`, **`message.created` ×2**,
`conversation.updated` ×2, all over `ws://localhost:13001/ws/messaging?token=<redacted>`.

Two `message.created` frames, not one — and the reason is a **client-side** fact rather than a
server-side duplicate. React's development double-mount leaves two `MessagingSocket` instances in the
same tab (`wsEvents`: open at 654 ms, a `1006` close at 1045 ms, then opens at 1245 ms and 1252 ms), and
the server's fan-out is **per user** (`registry.publishToUsers` writes to every connection that user
holds), so both of that user's connections receive the frame — once each. The DOM shows **one** row,
because the client de-duplicates on `id` **and** `clientMessageId` (`CoreMessagesView.mergeMessages`).
This is disclosed rather than polished away: it is what the instrument saw.

### 5.5 The 29 assertions, and exactly one that failed at run time

| assertion | sender | recipient |
| --- | --- | --- |
| visible message rows | 0 → **1** | 0 → **1** |
| `navigation.length` | 1 → **1** | 1 → **1** |
| POSTs into the thread (after baseline) | **1** | **0** |
| thread GETs (after baseline) | 0 | **0** |
| other messaging POSTs (`/read`) | — | **0** |
| `message.created` frames carrying this id | **2** | **2** |
| socket status | `متصل` | `متصل` |
| row carries the sent text | **yes** | **yes** (`data-own="false"`) |

All 29 checks are in `a4LiveSend.afterSend.checks`; **28 passed at run time** and the single failure was
`identityIsInTheActorsTenant` — a harness extraction bug, not a product or data problem. §6 records the
correction and its evidence.

### 5.6 Screenshots

| file | what it shows |
| --- | --- |
| `messaging/01-sender-before-send.png` | the sender's screen with its conversation selected and **0** message rows |
| `messaging/02-recipient-before-receipt.png` | the recipient's screen, its single conversation selected, the empty-thread copy visible |
| `messaging/03-sender-after-send.png` | the sender after its one send — **1** row |
| `messaging/04-recipient-after-receipt.png` | the recipient after the frame — **1** row, no reload |
| `messaging/05-recipient-new-row-highlighted.png` | the same row **outlined**, so the screenshot shows the element the assertion counted |
| `index/06-run-index-ids-and-markers.png` | the run index: run id, identity, conversation, message id, `clientMessageId`, marker, row/nav/POST/GET/frame counts, the redacted socket URL — **no credential, token or cookie** |
| `messaging-run-01-aborted/01-…png`, `02-…png` | A-run 1's two baselines, kept with its half-record (§3.3) |

## §6 — The one correction, and why it is a correction rather than a re-run

**What failed.** `POST /users` answers `{ user, temporaryPassword }` (`UsersService.adminCreate`). The
harness read the **envelope**, so `created.tenantId` was `undefined`, and the assertion
`identityIsInTheActorsTenant` compared `undefined === 'tenant-test-1'`. The identity had been created
correctly; the assertion was wrong.

**Why the run was not repeated.** A second A-run would create a **third** identity and a **second**
message — precisely what this phase's "no extra records" rule forbids. Re-sending to turn a red line
green would also be the worst possible habit for an evidence phase.

**What was done instead.** `node .tmp-720c-recheck.cjs` re-read the persisted facts through the
product's own route (`GET /users/:id` → **200**) and the database, recomputed the affected assertion,
and recorded everything as an explicit `recheck` block **beside** the original, untouched findings:

| recomputed assertion | result | source |
| --- | --- | --- |
| `identityIsInTheActorsTenant` | **true** | user row `tenantId = tenant-test-1`; actor profile `tenantId = tenant-test-1` |
| `identityIsTheOnlyRowCarryingThisRunMark` | **true** | exactly one `User` with `firstName = DEMO-PLAT-20261028-MSG-RECIPIENT-02` |
| `identityCarriesNoRole` | **true** | zero `UserRole` rows |
| `recipientIsAConversationMember` | **true** | one `ConversationMember` row for the conversation |
| `exactlyOneRowForTheClientKey` | **true** | one `Message` row |
| `exactlyOneRowCarriesTheMarker` | **true** | one row whose body contains the marker |
| `theRowIsTheOneTheRecipientReceived` | **true** | that row's id **is** `830b082c…` |
| `theMarkerRowIsTheConversationOnlyMessage` | **true** | `total = 1` |
| notifications for this message | **0** | consistent with both members being online |

`recheck.json` keeps the original verdict next to the corrected one (`failed: ['identityIsInTheActorsTenant']`,
`passedCount: 28`, `total: 29`), so the correction cannot be mistaken for a silent re-scoring. The
harness source was fixed as well (`envelope.user || envelope`), so a future run cannot repeat it.

**One more honest note on the instrument.** The recipient's socket status is read from the product's own
label (`متصل` = open, anything else = "reconnecting"), and the harness **polls** it for up to 30 s
instead of sampling once — because the first socket attempt of a page *can* be dropped and a delivery
claim is only meaningful against a socket that is actually open. In this run the socket was already open
on the first sample, and the frame had already arrived when the harness first looked
(`recipientFrameWaitMs: 0`).

## §7 — What each claim in this report rests on

| class | used for | never used for |
| --- | --- | --- |
| **live browser E2E** (two real browser processes, real WebSocket gateway, real composer, real DOM) | A2's login, A3's rail, A4 entirely | — |
| **API read-path verification** (`POST /users`, `POST /conversations`, `GET /conversations…`, `GET /users/:id`, `GET /rbac`) | A1, A2, A3, and every persistence claim in A4 | claiming anything about what a *screen* showed |
| **database read-only verification** (the app's own generated client) | identity tenant/roles, membership, the single persisted row, `lastMessageAt`, notifications, the ticket, the nine | claiming that a write path works (a row is not a request) |
| **component/unit tests** | **nothing in this phase** — no jest, no e2e and no suite was run; 7.12's S1 results are cited as 7.12's, not re-measured | any claim of regression safety for the 7.17 change (§9.2) |
| **static inspection** (source read, line-referenced) | §9.2 entirely, and the "why" statements about membership/fan-out/notification policy | any behavioural claim that a measurement could have made |
| **scheduled automation** | §9.1's PENDING verdict | inferring that anything ran, or that 7.15A's result is the schedule's result |

## §8 — Workstream B: evidence, manifest and README integrity

### 8.1 The manifest

| check | result |
| --- | --- |
| parses as UTF-8 | **yes** |
| byte-order mark | **none** (`first bytes = 123,10,32` — `{\n `) |
| rows before → after | **50 → 53** |
| pre-existing rows rewritten | **0** — the backup `docs/evidence/phase-7.20c/manifest-pre-append.json.bak` is the byte-exact pre-append file, and a post-append comparison shows row 1 unchanged |
| new rows | `830b082c…` (the message), `a8cee091…` (the identity), `c381a2bc…` (A-run 1's empty conversation) — each with `phase: 7.20C` and `report:` naming **this** document |
| appended twice? | the append script refuses on a `(phase, recordId)` clash, which is why it is safe to re-run |
| every evidence path exists | **yes** — `missingFromDisk: 0` across all 53 rows |
| record ids | no unexplained repetition: three ids appear twice each, in all three cases the **same module** describing the same record twice (a read-back row / a later lifecycle step) — reported, not "fixed" |
| unreferenced screenshots | **3**, listed and left in place (`hr-leave/01-before.png`, `hr-leave/02-after-create.png`, `messaging/01-list.png`) |
| byte-identical screenshots | **3 groups**, listed: `blog/01-before == blog/03-after-publish`, `calendar/01-month == calendar/02-after-create`, `messaging/01-list == messaging/02-after-send` |
| zero-byte files | **0** |
### 8.2 The three renderer corrections (and the two repairs they needed)

The README is generated, so the only honest way to fix it is to fix the generator. Four statements
stopped being true the moment a **third** phase began appending rows:

| # | before | after | why it was wrong |
| --- | --- | --- | --- |
| 1 | the later-phase table printed **one hard-coded report path** | `r.report` when the row names one, the 7.20B path otherwise | a 7.20C record would have been attributed to the 7.20B report |
| 2 | the later-phase table had `Phase / Module / Record id / Status / Report` | `Phase / Module / Record id / Route / Final state / Report / Evidence` | the brief asks for an index with route, final state and evidence link; the data was already in the rows |
| 3 | `Screenshot inventory — N files, M manifest references` | `N Phase 7.19 PNG files, M referenced evidence paths`, plus a bullet that counts the later phases' PNGs and JSON artifacts separately | the two numbers were silently about different sets once later phases referenced their own evidence |
| 4 | the coverage table printed only the **first** id of a row whose `recordId` is a comma-joined list | `allIds()` prints every id | two ids of the `hr-mission-catalogue` row (`c69bdb35…`, `00af8a8b…`) existed in the manifest and appeared **nowhere** in the README — found by the reconciliation check, not by eye |

Two things went wrong **while making** those corrections, and both are recorded rather than buried:

* the inserted bullet quoted paths with **backticks inside a template literal**, which broke the
  renderer's own syntax. Caught by running `node --check` immediately after patching; repaired by
  `.tmp-720c-fix-renderer-escape.cjs`, which escaped exactly those three lines.
* wrapping the report cell in a ternary moved one closing bracket (same *count*, wrong *order*),
  caught the same way and repaired by `.tmp-720c-fix-renderer-line229.cjs`, which replaces that whole
  line with the byte-exact correct one. A third pass removed a duplicated bullet a mis-matched marker
  had inserted.
* the table's header declared seven columns but the row template produced **six**, so the evidence links
  the brief asks for were absent from every row. The reconciliation check found it (the table looked
  right and parsed as markdown, which is exactly why a check beats an eye); `.tmp-720c-fix-renderer-evidence-cell.cjs`
  inserted the cell and `.tmp-720c-fix-renderer-closers.cjs` repaired the brackets that followed it.

The patch script now verifies its corrections by their **applied state** rather than by replaying a
fragile string replacement, so a re-run prints `ALREADY APPLIED` four times and writes nothing.

### 8.3 The README, reconciled against the manifest

| measurement | value | how |
| --- | --- | --- |
| characters | **26 250** | JavaScript string length |
| UTF-8 bytes on disk | **29 002** | file size, and `Buffer.byteLength` agrees |
| lines | **291** | newline count (`Get-Content` reads 291 lines) |
| BOM | **none** | first three bytes are `35,32,80` (`# P`) |
| Coverage header | **26 rows, 20 modules** | regenerated from the manifest |
| records / observed surfaces | **26 / 27** | the manifest's own split |
| manifest record ids printed in the README | **all of them** | `readmePrintsEveryManifestRecordId: true` |
| ids printed that the manifest does not hold | **none** | `readmePrintsNoUnknownRecordId: true` |
| routes named by rows that resolve to a real page | **all** | 94 page routes scanned under `apps/web/src/app`; `everyNamedRouteResolvesToARealPage: true` |
| repository-relative paths the README quotes that do not exist | **0** | this check is what forced this report to exist before the index could pass |
| appended rows now shown in the README | **4** (1 from 7.20B, 3 from 7.20C) | with route, final state, report and evidence columns |

**A metric note the brief asks for explicitly:** the renderer's console line prints
`292 lines, 26250 bytes`, but 26 250 is the **character** count; the file is **29 002 bytes** on disk
and 291 newlines. Both numbers are recorded in `evidence-index.json`, where the units are named, and the
mismatch is disclosed rather than repeated.

### 8.4 The new evidence, and its safety

| artifact | bytes | contains |
| --- | --- | --- |
| `recipient-e2e-02.json` | 31 083 | the whole run: preflight, identity, membership, baselines, frames, both tabs' snapshots, the 29 checks, the verification block |
| `recheck.json` | 3 141 | the correction of §6 |
| `recorded-facts.json` | 7 968 | this phase's records, the prior conversation, the ticket's 4 comments, the nine + core-trail aggregates |
| `evidence-index.json` / `.md` | 44 672 / 12 476 | the index + 13 reconciliation checks |
| `environment-before.json` / `environment-after.json` | 5 220 / 5 219 | git, pm2, ports, containers, environment separation |
| `schedule-status.json` | 4 218 | §9.1, including the PENDING verdict and its arithmetic |
| `recipient-e2e-01.json` | 12 155 | A-run 1's half-record |
| 8 PNGs | 27 538 – 88 095 | the screens of §5.6 |

**Credential safety:** the one-time secret was never written, printed or logged; the socket URL is
recorded with `token=<redacted>`; no cookie, authorization header or browser storage dump appears in any
artifact. `recipient-e2e-02.json` contains `roles: []` and `permissionCount: 0` for the test identity —
facts about privileges, not credentials.
## §9 — Workstream C

### 9.1 C1 — the Phase 7.15 scheduled collection: **PENDING**

| field | value | source |
| --- | --- | --- |
| schedule id | `sched_80d2c221-1b6d-4da0-8f44-83a3fb59487a` | the scheduler's read-only list |
| kind / cron | one-time (`cronPattern: "0"`), `enabled: true`, `mode: act`, `maxParallel: 1` | same |
| `nextRunAt` | `1793204100000` = **2026-10-28T16:15:00.000Z** | same |
| observation instant | **2026-10-28T05:23:52.991Z** | `Date.now()` at the read |
| distance to the run | **39 068 s** = 10 h 51 m 08 s — in the **future** | arithmetic on the two values |
| has it executed? | **no** | a one-time schedule whose `nextRunAt` is still ahead has not fired; the row is still enabled with that same time |
| result available? | **no** | there is nothing to retrieve — and nothing was inferred from the fact that a *different* run succeeded |
| interaction performed | the read-only list operation only. **No** create, update, pause, resume, delete or run-now, and no field was modified | this session's tool calls |

**The distinction this phase is required to keep (and does):**

| | Phase 7.15A | the Phase 7.15 schedule |
| --- | --- | --- |
| what | an explicitly authorised, one-off intervention that advanced **only** `next_at` on the nine rows so the deployed 7.13 actor-identity fix could be validated | the one-time, read-only **collection** of the nine events' final outcomes |
| status | **COMPLETE — 9/9 `AUDIT PERSISTED`** (its own report) | **PENDING — not executed** |
| evidence | `docs/reports/PHASE-7.15A-ACCELERATED-OUTBOX-OUTCOMES.md` | this section, `schedule-status.json` |

**An interim read, so the state of the nine is not left ambiguous.** While working on unrelated
workstreams the trail was read `SELECT`-only: all **nine** auditIds are present in
`core_db."AuditLog"`, each with `userId = NULL` and an `actorIdSnapshot` equal to its payload's actor,
written at `2026-10-27T23:25:44Z` — the 7.15A pass. Aggregates at that instant: **1389** trail rows,
**42** carrying a snapshot, **386** with a null user, the 7.14 probe row present exactly once. This is
**not** the scheduled collection's result: no per-event classification, no outbox fingerprint and no
relay-log check were produced here, and none of the nine was rescheduled, replayed, acknowledged or
deleted.

### 9.2 C2 — the Audit Consumer readiness note

`docs/reports/PHASE-7.17-AUDIT-CONSUMER-IMPLEMENTATION-READINESS.md` is written and is **preparation
only**: no file under `apps/api/src`, no schema, no migration, no relay configuration and no runtime was
touched, and no test was executed.

What it establishes, from source rather than memory:

* the consumer's disposition today (`audit-ingest.consumer.ts:212-216`) **destroys** every rejection that
  is not `AUDIT_WRITE_FAILED`, while its only retry is `nack(..., requeue=true)` **in place** with no
  attempt counter, no delay and no cap (`:164-175`);
* the four relays already do the opposite — backoff capped at 5 minutes, `REJECTED_PARK_AFTER_ATTEMPTS =
  100`, park-on-first-attempt for `AUDIT_ACTOR_UNRESOLVED` (7.12), and never a silent discard;
* the approved change is requeue-by-default with the code logged, a bounded retry, and the **cheapest**
  durable terminal artifact (a queue with no consumer), with S3 deferred unless one of the three
  observed triggers appears, and S2 explicitly **not** folded in;
* the tests, the migration implications (`none` for this change), the rollout, the code-only rollback,
  the eight refusals, and the **four missing decisions** are each named;
* its first prerequisite — the 7.15 collection reporting — is exactly the PENDING item of §9.1, and that
  is why 7.17 is *ready to be started* and not *started*.

## §10 — The two extra ticket comments: `KEEP`, unchanged

| field | value |
| --- | --- |
| Ticket | `168b1e1b-6084-4518-a73b-3d3eb22d82b6` |
| Comment rows now | **4** — the same four 7.20B recorded |
| The two `KEEP` comments | `9b034b89-bc38-472e-bf2d-beb58172ae7c` (public, `2026-10-28T02:28:32.204Z`), `d36c8665-7214-4bad-a1ec-1a42ca5d35f6` (internal, `2026-10-28T02:28:32.254Z`) |
| Edited / deleted by this phase | **no** — no comment route was called at all; the product still exposes only `GET`/`POST :id/comments`, so there is no supported delete to call |
| Disposition | **`KEEP`**, carried forward unchanged; a cleanup still needs an explicit authorisation and the two exact ids |

## §11 — Final verification

### 11.1 The exact changed-file list (this phase)

New (all untracked, none staged):

* `docs/reports/PHASE-7.20C-RECIPIENT-E2E-AND-EVIDENCE-INTEGRITY.md` (this file)
* `docs/reports/PHASE-7.17-AUDIT-CONSUMER-IMPLEMENTATION-READINESS.md`
* `docs/evidence/phase-7.20c/**` — 10 JSON/MD artifacts + 8 PNGs (§8.4) + the pre-append manifest backup
* harnesses: `.tmp-720c-recipient.cjs`, `.tmp-720c-recheck.cjs`, `.tmp-720c-facts.cjs`,
  `.tmp-720c-envcheck.cjs`, `.tmp-720c-evidence-index.cjs`, `.tmp-720c-manifest-append.cjs`,
  `.tmp-720c-patch-renderer.cjs`, `.tmp-720c-fix-renderer-escape.cjs`,
  `.tmp-720c-fix-renderer-line229.cjs`, `.tmp-720c-fix-renderer-bullet-dup.cjs`,
  `.tmp-720c-fix-renderer-bullet2.cjs`, `.tmp-720c-fix-renderer-evidence-cell.cjs`,
`.tmp-720c-fix-renderer-closers.cjs`, `.tmp-720c-wsprobe.cjs`, and the run logs
  `.tmp-720c-run.log` / `.tmp-720c-run2.log` (+ `.err` files, both empty)

Modified (2 files, both generated/committed by this phase's own scripts):

* `docs/evidence/phase-7.19/manifest.json` — **appended** 3 rows (50 → 53); no existing row changed
* `docs/evidence/phase-7.19/README.md` — **regenerated** from the manifest by the patched renderer
* `.tmp-719-render-readme.cjs` — the three corrections of §8.2 (a harness, not product source)

**Untouched:** every file under `apps/api/src`, `apps/web/src`, `apps/api/prisma/**`, `infrastructure/**`,
`.github/**`, and every Phase 7.19/7.20/7.20A/7.20B report and screenshot.
### 11.2 Nothing was changed or deleted that had to be preserved

| check | result |
| --- | --- |
| Phase 7.19 conversation `396f06c3…` | **intact** — 2 messages (the 7.19 message and the 7.20B live message), 3 members |
| Phase 7.19 ticket and its 4 comments | **intact**, including both `KEEP` ids (§10) |
| the nine historical audit events | **not touched** — no reschedule, replay, acknowledge, retry or delete (§9.1) |
| the 7.14 probe row | present exactly once |
| any earlier outbox row | no write of any kind |
| demonstration records deleted by this phase | **none** |

### 11.3 No service was restarted — and the one reload that was observed

| reading | before | after |
| --- | --- | --- |
| `pm2 ariya-api` | `online`, **restarts 31**, pid **25264** | `online`, **restarts 31**, pid **25264** |
| `pm2 ariya-web` | `online`, restarts 1, pid 21156 | identical |
| `pm2 ariya-docker-watch` | `online`, restarts 0 | identical |
| listener on :13001 | pid **24028** | pid **24028** |
| listener on :13000 / :15433 | 25876 / 17232 | 25876 / 17232 |

**Disclosed, not hidden:** earlier in this session the Development API's *watcher* reloaded its app
process twice (`Nest application successfully started` at pid 13684 then pid 24028, timestamps
`2026-10-28T05:33:19Z`), and one browser socket was dropped with code `1006` around that moment. This
phase issued **no** restart command, and a **control experiment** was run to establish that its own files
are not the cause: creating a repo-root harness file produced **0** new `File change detected` lines and
**no** change of listening pid. The pm2 restart counter never moved (`31` before and after), which is what
distinguishes "a dev watcher recompiled" from "the phase restarted the service". It is recorded here
because §0 must not claim a cleaner history than the evidence supports, and because it is why the A4
harness *polls* for a live socket instead of sampling it once (§6).

### 11.4 Blockers and defects found in this phase

| # | item | status |
| --- | --- | --- |
| 1 | `POST /users` answers `{ user, temporaryPassword }`; reading the envelope made one assertion fail | **fixed** in the harness, corrected in evidence, and recorded as `recheck` (§6) |
| 2 | a detached run whose *launcher command* also waits is killed with the command | **fixed**: launch and poll are separate commands; A-run 1's cost is disclosed (§3.3) |
| 3 | the README renderer hard-coded one report path and counted two different sets in one sentence | **fixed** in the generator, with two repair scripts, then re-verified (§8.2) |
| 4 | `nest start --watch` can reload the Development API on its own, dropping open sockets | **environment property**, not a phase action; measured, disclosed (§11.3), and the harness tolerates it by polling |
| 5 | A-run 1's identity `afb4698e…` can no longer authenticate | **blocker by design** — its one-time secret was deliberately not persisted; the identity is retained as a documented fixture (§3.3/§3.4) |
| 6 | there is still no negative control using a *separate* unauthorized account | **not needed**: the same authenticated recipient against a thread it is not a member of is a stronger control (§4.3) |

### 11.5 What this phase does **not** claim

* It does not claim a **multi-user** or **multi-tenant** delivery guarantee: one sender, one recipient,
  one conversation, one event type, one instance.
* It does not claim the two `message.created` frames are two deliveries: they are one fan-out to two
  live connections of the same user (§5.4).
* It does not claim any **test-tier** result: no jest, no e2e and no broker test was run.
* It does not claim the Audit Consumer change is safe to ship: it says what the change must be and what
  must be proven before it ships (§9.2).
* It does not claim the scheduled 7.15 collection ran, and it does not use 7.15A's success as a proxy for
  it (§9.1).

## §12 — One-line summary

**A newly created, role-less Development identity authenticated through the product, was made a member
through the product, and received a message the sender typed into the real composer: one POST, one
persisted row, `message.created` with that exact id, one visible row in its own DOM and no navigation —
while the two ticket comments stayed `KEEP`, the manifest grew only by appends, the generated README was
reconciled against it, the 7.15 schedule was read and left PENDING, and the Audit Consumer change was
prepared without touching a line of product source.**
