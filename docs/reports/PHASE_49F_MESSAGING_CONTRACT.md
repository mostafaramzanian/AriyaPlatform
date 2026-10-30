# Phase 49F — Internal Messaging: Contract

Frozen before implementation. Every route/event below is implemented exactly as
written; nothing outside this document is added.

## Scope guards

- No Kafka, no Redis Pub/Sub, no Bull, no Socket.IO. Transport is
  `@nestjs/platform-ws` (raw `ws`).
- Postgres (Core, `CORE_DATABASE_URL`) is authoritative. WebSocket is a delivery
  optimisation only: a message is persisted **before** it is fanned out, so a
  client that never receives the push still recovers it via HTTP.
- Auth/JWT/RBAC/Tenant/Audit/Notification architecture is unchanged. The gateway
  reuses the same JWT secret/audience/issuer and the same `tokenVersion` check
  `jwt.strategy.ts` performs.
- Identity is always derived from the JWT subject. No route or event accepts a
  `userId`, `senderId` or `tenantId` from the client.

## HTTP surface (`/api/v1`, all `JwtAuthGuard`)

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/conversations` | Caller's conversations, cursor page, newest activity first |
| GET | `/conversations/unread-count` | Total unread across the caller's conversations |
| POST | `/conversations` | Create/return a DIRECT conversation, or create a GROUP |
| GET | `/conversations/:id` | One conversation the caller belongs to |
| GET | `/conversations/:id/messages` | Cursor page of messages, newest first |
| POST | `/conversations/:id/messages` | HTTP fallback for sending (same path as WS) |
| POST | `/conversations/:id/read` | Advance the caller's `lastReadAt` |
| POST | `/conversations/:id/attachments` | Upload one file, returns an attachment ref |
| GET | `/conversations/attachments/:id` | Authorized download (302 to storage URL) |

Literal segments (`unread-count`, `attachments`) are declared before any
parameterised path, per the Nest route-order trap documented on
`UsersController`.

Pagination: `{ cursor?, limit? }` in, `{ items, hasMore }` out. Default 30, max
100. Same shape as Directory (49D-1) and Notifications (49E).

## WebSocket surface

Endpoint: `/ws/messaging`. Token supplied as `?token=` on the handshake
(browsers cannot set headers on `WebSocket`). Unauthenticated or stale-version
tokens are closed with `4401` before any event is processed.

Client → server:

| Event | Payload | Effect |
| --- | --- | --- |
| `conversation.subscribe` | `{ conversationId }` | Membership-checked; joins the room |
| `conversation.unsubscribe` | `{ conversationId }` | Leaves the room |
| `message.send` | `{ conversationId, body, clientMessageId?, attachmentIds? }` | Persist, then fan out |
| `message.read` | `{ conversationId }` | Advance `lastReadAt`, then fan out |
| `typing.start` / `typing.stop` | `{ conversationId }` | Ephemeral, never persisted |

Server → client:

| Event | Payload |
| --- | --- |
| `message.created` | The persisted message projection |
| `message.read` | `{ conversationId, userId, lastReadAt }` |
| `conversation.updated` | `{ id, lastMessageAt, lastMessage, unreadCount }` |
| `presence.changed` | `{ userId, status: 'online' \| 'offline' }` |
| `typing.changed` | `{ conversationId, userId, isTyping }` |
| `error` | `{ event, message }` — never a stack trace |

Send throttling is a bounded in-gateway counter (30 messages / 10 s per
connection); `rate-limit.middleware.ts` is HTTP-only and stays untouched.

Fan-out goes through `ConnectionRegistry`, an interface with a single in-process
implementation. A future multi-node adapter replaces that class only — no
service or gateway change.

## Data model (Core schema only)

- `Conversation` — `type` (DIRECT|GROUP), `tenantId`, `name`, `createdBy`,
  `directKey` (unique, `sorted(a,b)` for 1:1 dedupe), `lastMessageAt`.
- `ConversationMember` — `lastReadAt` holds conversation-level read state, so no
  per-message receipt table exists. Unique on `(conversationId, userId)`.
- `Message` — `body`, `clientMessageId` (unique per sender+conversation, for
  idempotent retries), no edit/delete columns.
- `MessageAttachment` — `fileName`, `mimeType`, `size`, `storageKey`. Reuses
  `IStorageProvider` (MinIO) and the store-then-cleanup-on-failure pattern from
  `MediaService`. 10 MB cap, MIME allowlist.

## Deferred (explicitly not built)

- Organization/department broadcast messaging (§10): Core has no department or
  group membership model — `User.department` is a free-text label, not a
  membership edge. Building it would require inventing an org-structure domain.
- Message edit/delete/reactions/threads, pinned messages, message search,
  voice/video, read receipts per message, external federation.

## Amendment — 2026-10-29 (Phase 7.27): how the handshake is authenticated today

The line in *Scope guards* that says the gateway "reuses the same JWT secret/audience/issuer and the
same `tokenVersion` check `jwt.strategy.ts` performs" described the gateway while it verified tokens
itself with `JwtService`. Phase 51-HR-ARCH-3A replaced that with the platform `TokenVerifier` — the
same class the HTTP guard chain uses — so there is one definition of an acceptable token per process,
and it has two trust levels:

- **asymmetric (the posture this deployment runs)** — RS256 only. `tid`, `ver` and `perm` are the
  authority: the socket's tenant is the verified `tid` claim and **no Core read happens on the
  handshake**. Revocation is the deny-set (`platform.revocation@v1`, ADR-0006 §C) keyed by `ver`.
- **legacy bridge (shared secret)** — HS256 carrying Core's `tokenVersion`, re-read from the database
  on every handshake, exactly as this document described.

Both levels close an unacceptable handshake with 4401 before any event is processed, which is what
the WebSocket section actually promises. Two consequences worth stating, because the Phase 7.27
diagnosis turned on them:

1. A client must present a token minted by the deployment's own issuer; an HS256 token with the old
   shared secret is refused in the asymmetric posture, and that refusal is correct.
2. `apps/api/test/messaging.e2e-spec.ts` runs the whole suite in BOTH postures (`P727_TRUST`) and
   asserts at boot that the posture it selected is the one the app actually has.

Presence payloads: the `presence.changed` event carries `{ userId, status }` as listed above, and the
HTTP route `GET /conversations/:id/presence` returns `{ userId, status, lastSeenAt }` — `lastSeenAt`
was added with durable last-seen (Phase 7.25/7.26) and is `null` while the member has a live socket.

## Amendment — 2026-10-29 (Phase 7.28): how this suite is run, and what its teardown guarantees

Running it is now a documented command rather than an ad-hoc script:

```bash
npm run test:e2e:messaging-49f --workspace=apps/api      # the suite + its harness tests
npm run test:e2e:messaging-49f:harness --workspace=apps/api   # DB-free harness tests only
npm run test:e2e:messaging-49f:prepare --workspace=apps/api   # create/migrate the isolated database
```

`apps/api/scripts/run-messaging-49f.cjs` refuses to write anywhere until it has (1) derived a
phase-scoped database name, (2) checked the endpoint against an allowlist and a never-touch list,
(3) read the cluster's `pg_control_system()` identity, and (4) been given either
`E2E_PG_EXPECTED_SYSTEM_ID` or an explicit `E2E_49F_ACCEPT_CLUSTER` acknowledgment. It mints a fresh
RSA key set per run for the asymmetric posture (and a random shared secret for the legacy one), so no
run depends on a developer's `.env` for signing material.

What the suite guarantees about its own resources (Phase 7.28 §B):

- Every socket it opens is tracked in a run-scoped registry (`test/support/messaging-socket-harness.ts`),
  and a per-test `afterEach` closes them — including after a failed assertion, a timeout or a refused
  handshake. Pending `waitFor` waiters are rejected and their timers cleared when their socket dies.
- The run's `afterAll` closes sockets, then fixtures, then the application, each in its own `try`, so a
  cleanup failure cannot skip the steps after it or replace the assertion that caused it.
- The suite runs with `forceExit: false` and `detectOpenHandles: true`: leaked handles are reported, not
  hidden. The only wall-clock limit is the runner's, which kills the Jest process IT started, by PID.
- Strict ts-jest diagnostics are on (no `warnOnly`), so a type error stops the run before a test executes.
