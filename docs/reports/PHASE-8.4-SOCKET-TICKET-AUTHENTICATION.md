# Phase 8.4 — one-use socket tickets replace the JWT in the WebSocket URL

**Workspace** `E:\Ariya-Dev\` · **Tier** staging (`127.0.0.1:14001` API, `13000` web, `14080` edge nginx,
`https://leverage-domain-washtub.ngrok-free.dev` public) · **Evidence**
`docs/evidence/socket-ticket-auth/*.json` · **Harnesses** `.tmp-s84-accept.cjs`,
`.tmp-s84-browser.cjs`

## §1 Verdict at a glance

| #   | Question                                                 | Verdict                                   | What it rests on                                                                                                                                                                                                   |
| --- | -------------------------------------------------------- | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | Can a reusable credential still reach the socket?        | **NO**                                    | the handshake reads a ticket and nothing else: no query parameter, no header fallback, no cookie (`messaging.gateway.ts:470`), and `messagingSocketUrl()` cannot produce a query string (`messaging-socket.ts:88`) |
| 2   | Can a captured handshake open a second socket?           | **NO**                                    | the record is spent by ONE Lua `GET`+`DEL`, so the replay through the tunnel closes without `connection.ready` (E1, three targets)                                                                                 |
| 3   | Does the credential leak into the 101 response?          | **NO**                                    | `handleProtocols` selects the application protocol explicitly; the observed upgrade response carries 4 (direct), 12 (edge) and 14 (tunnel) headers and none contains the ticket (D3)                               |
| 4   | Is the credential in any URL an access log would record? | **NO**                                    | `ws://…/ws/messaging` with no query string at all (D4); the deployed browser chunk carries `aria.ticket.` and no `?token=` socket path                                                                             |
| 5   | Does an outage look like a bad credential?               | **NO**                                    | `consume` answers `unavailable` → 4503; only `refused` → 4401 (`socket-ticket.service.ts:98`)                                                                                                                      |
| 6   | Do the gates hold?                                       | **YES for everything this phase touched** | messaging unit suites 131/131, ticket suites 21/21, harness 19/19, web messaging/realtime 109/109, `tsc --noEmit` clean, eslint clean, prettier clean                                                              |
| 7   | Is staging running the new contract?                     | **YES**                                   | `dist-staging` rebuilt and pm2-restarted; `.next-staging` rebuilt (`BUILD_ID` 19:28:23) and pm2-restarted; 22/22 acceptance checks pass on **local, edge and public tunnel**                                       |

## §2 What changed

**New — `apps/api/src/messaging/socket-ticket.protocol.ts`** (pure, no I/O): the subprotocol names, the
`aria.ticket.` token prefix, the 43-character base64url grammar, the Redis key derivation (`SHA-256` of
the ticket), 30-second TTL, 60-per-minute issuance ceiling, the offer parser (ambiguity → no ticket), the
`handleProtocols` selector, and the Origin predicate.

**New — `socket-ticket.service.ts`**: `issue()` binds a ticket to a verified principal (claims when they
carry `tid`, Core read otherwise — the same bridge the HTTP strategy uses), spends one unit of the shared
per-principal budget, and writes a hash-keyed record with `EX 30`. `consume()` spends it with one atomic
script and answers `granted` / `refused` / `unavailable`.

**New — `socket-ticket.controller.ts`**: `POST /api/v1/messaging/socket-tickets`, `JwtAuthGuard`,
`201`, `Cache-Control: no-store`, **no request body** — the identity is `req.user`, so no caller can ask
for someone else's ticket because the field does not exist.

**Rewritten — `messaging.gateway.ts`**: `TokenVerifier` and `extractToken` are gone. The handshake is a
fixed order — negotiated subprotocol, then Origin, then the ticket (spent), then durable identity — and
`MessagingGatewayOptions` installs an explicit `handleProtocols` so a ticket can never be echoed back in
the `101`.

**Changed — `messaging.module.ts`**: registers the controller and the service, and imports
`RedisModule` explicitly (a `@Global()` module is not in the graph until something imports it, and this
is the module that cannot work without it).

**Changed — `apps/web/src/lib/messaging-socket.ts`**: `messagingSocketUrl()` no longer takes a token;
`requestSocketTicket()` exchanges the session over HTTPS; `socketProtocols()` puts the application
protocol first and the ticket second; `connect()` mints **one ticket per attempt**, reports issuance
failure separately (`onTicketIssueFailed`) and never caches a ticket.

**Changed — `apps/web/src/components/providers/RealtimeProvider.tsx`**: the same exchange per connect
attempt, with the ticket held in a local for the lifetime of the handshake only.

## §3 The contract, as a wire description

```
POST /api/v1/messaging/socket-tickets          Authorization: Bearer <access JWT>
  201  { "ticket": "<43 base64url chars>", "expiresIn": 30 }   Cache-Control: no-store
  401  untrusted / expired / missing session                    (nothing is minted)
  429  more than 60 issuances for this principal in the minute
  503  the shared issuance counter is unreachable

GET /ws/messaging                              Sec-WebSocket-Protocol: aria.messaging.v1, aria.ticket.<ticket>
  101  Sec-WebSocket-Protocol: aria.messaging.v1                ← never the ticket
  then connection.ready, or a close:
     4401  the ticket was refused (unknown, expired, spent) / the Origin is not trusted / no ticket at all
     4503  verification was impossible (Redis or durable source unreachable) — retry, do not refresh
```

Two properties are worth stating out loud because they are the reason the shape was chosen:

- **The order is the security argument.** The subprotocol is checked first (a socket that did not
  negotiate it had no way to present a ticket), then the Origin, then the ticket — so a cross-site page
  that captured a ticket cannot spend it, and the legitimate client's ticket survives the attempt.
- **The bridge did not move.** A ticket minted from a token with `tid` carries the tenant and the
  handshake reads no Core row; a ticket without one makes the handshake re-read the user exactly as the
  HTTP strategy's legacy path does. Both branches still ask durable state before `accept()`.

## §4 What was executed, and what it proves

| Command (from `E:\Ariya-Dev`)                                                    | Result                                                                                                                                                                                                                             | Reaches                                                                                                                                                                       |
| -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `jest src/messaging` (api)                                                       | **131 passed / 0 failed**                                                                                                                                                                                                          | the rewritten handshake, the heartbeat probe, the registry                                                                                                                    |
| `jest socket-ticket` (api)                                                       | **21 passed / 0 failed**                                                                                                                                                                                                           | issuance (hash key, TTL, budget, claims vs Core), consumption (granted once, malformed never reaches Redis, `unavailable` on outage), the route's guard/201/no-store contract |
| `jest --config jest-messaging-49f.config.js --testPathPatterns harness`          | **19 passed / 0 failed**                                                                                                                                                                                                           | the harness's own wire assertions: URL credential-free, offer order, negotiated protocol                                                                                      |
| `jest` (api, whole suite)                                                        | 383 suites, 5867 tests, **21 failed — all pre-existing and none in messaging/auth** (`support.service`, `commerce-isolation`, `production-isolation`, `bom.*`, `check-request*`, `inventory-isolation`, `hr-notification.gateway`) | unrelated work-in-progress in this tree; listed so the number is not mistaken for this phase                                                                                  |
| `tsc --noEmit -p apps/api/tsconfig.json`                                         | **no output** (clean)                                                                                                                                                                                                              | all production API code                                                                                                                                                       |
| `jest` (web, whole suite)                                                        | 212 suites, 2962 tests, **20 failed — all pre-existing and none in the socket path** (`AuthPageFooter`, `CoreSidebarPersonalization`, `cms-api`, `CoreDashboard`)                                                                  | the same caveat as above                                                                                                                                                      |
| `jest src/lib/__tests__/messaging-socket.spec.ts` (web)                          | **46 passed**                                                                                                                                                                                                                      | the client: URL carries nothing, one ticket per attempt, refresh-before-issue ordering, issuance failure is its own event                                                     |
| `jest …RealtimeProvider.spec.tsx …CoreMessagesView.spec.tsx` (web)               | **57 passed**                                                                                                                                                                                                                      | the provider's bind → resync → status path with a ticket-mocked transport                                                                                                     |
| `eslint` on every changed file (both apps) · `prettier --check` on the same list | **clean**                                                                                                                                                                                                                          |                                                                                                                                                                               |

Two findings from the gates are worth recording because they were real regressions in this change:

1. **The provider awaited an HTTP call, so fifteen page-level specs stopped constructing a socket.** The
   fix is at the root, not per spec: `jest.setup.ts` now answers `corePost('/messaging/socket-tickets')`
   for every test, so no unit test can depend on an API being reachable. The one suite that tests the
   real transport (`core-http.spec.ts`) opts out with `jest.unmock`.
2. **`CoreNotificationBell.realtime.spec.tsx` replaces that module's mock**, so it needed the ticket
   answer locally as well — a factory that replaces the setup's mock silently drops everything it does
   not name.

## §5 Staging acceptance — 22 checks, three targets

`node .tmp-s84-accept.cjs --via=<local|edge|ngrok-ws>` mints a real RS256 token from the deployment's
own signing key for `admin@localhost` (`sub=super-admin-user`, `tenant=tenant-test-1`), then walks the
whole contract. It never writes anything except its evidence file and the tickets it spends.

| Target     | API / socket                                                             | Result                   |
| ---------- | ------------------------------------------------------------------------ | ------------------------ |
| `local`    | `127.0.0.1:14001`                                                        | **22 passed / 0 failed** |
| `edge`     | `127.0.0.1:14080` (staging edge nginx)                                   | **22 passed / 0 failed** |
| `ngrok-ws` | issuance local, handshake `wss://leverage-domain-washtub.ngrok-free.dev` | **22 passed / 0 failed** |

The checks that carry the phase (observed values from the runs):

| Id    | Claim                                                                                          | Observed                                                                      |
| ----- | ---------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| B1–B4 | issuance answers `201`, a 43-char base64url ticket, `Cache-Control: no-store`, `expiresIn: 30` | `201`, `S7lKsBwAAD…`, `no-store` (`private, no-store` through the edge), `30` |
| B5–B6 | no session → `401` and **nothing minted**                                                      | `401`, body has no `ticket` field                                             |
| C1    | the record is keyed by the SHA-256 of the ticket and holds the bound identity                  | `sub=super-admin-user`                                                        |
| C2    | it expires on its own                                                                          | `30s` (TTL read from Redis)                                                   |
| C3    | no key contains the raw ticket                                                                 | 2 ticket-shaped keys, 0 containing it                                         |
| D1–D2 | the ticket opens the socket; the negotiated protocol is the application one                    | `ready`, `aria.messaging.v1`                                                  |
| D3    | the `101` response does not echo the ticket                                                    | 101 with 4 / 12 / 14 headers, none containing it                              |
| D4    | the credential is not in the URL                                                               | `ws://…/ws/messaging` (no `?`)                                                |
| D5    | spending removes the record                                                                    | absent immediately after the handshake                                        |
| E1    | a replay is refused                                                                            | `4401 WebSocket ticket is invalid, expired or already used`                   |
| E2    | no ticket at all is refused                                                                    | `4401 A WebSocket ticket is required`                                         |
| F1    | an Origin outside the allowlist is refused                                                     | `4401 Origin is not trusted`                                                  |
| F2    | the configured Origin (`https://leverage-…ngrok-free.dev`) is accepted                         | `ready`                                                                       |
| G1–G2 | a reconnect mints a **different** ticket and is accepted                                       | new value, `ready`                                                            |

The tunnel run also answers the one question only the tunnel can: ngrok **replaces** the `Authorization`
header with its own Basic credential (`www-authenticate: Basic realm="Aria ERP (temporary acceptance)"`,
body `401 Unauthorized` in `text/plain`), which is why a Bearer cannot be sent through it and why the
ticket is minted locally and only _spent_ through the public origin. The credential path that matters —
`Sec-WebSocket-Protocol` — crosses ngrok untouched, which is what D2/D3 prove.

**Browser leg — partial, and stated as such.** `.tmp-s84-browser.cjs` loads the deployed bundle through
the tunnel (page title `پیامها`, i.e. the messages route rendered, and **no credential-bearing URL was
recorded**). It did **not** observe a WebSocket, because the session was planted as an access token in
`localStorage` and the app's auth provider requires the refresh-token pair to consider a session live; the
socket therefore never opened. What the deployed _transport_ does is proven by the `ngrok-ws` run with the
real `ws` client over TLS, and the compiled chunk is confirmed to carry `aria.ticket.`. A browser proof
needs an interactive login (the `ARIYA_DEV_PASSWORD` credential this session does not hold).

## §6 What is NOT proven, and the risks that remain

1. **A browser handshake through the tunnel is not proven end to end.** The client's own `WebSocket`
   creation is covered by unit tests (46) and the same offer is proven on the wire by the harness and the
   acceptance runs, but no real browser was observed completing it. One interactive login closes this.
2. **The seven module journeys were not executed.** They need the same session as (1). Nothing about them
   changed in this phase — the transport they use is the one proven above — but they are not evidence.
3. **`aria.ticket.` prefixes are visible to a proxy.** The ticket is opaque and single-use, so metadata
   exposure is not credential exposure, but it IS a signal in a trace.
4. **Issuance is bounded inside the service (60/min per principal in shared Redis), not by the HTTP
   rate-limit decorator.** Deliberate: a per-process decorator would not hold across instances.
5. **Redis is now a hard dependency of the socket boundary.** A ticket must be spendable by whichever
   instance receives the handshake; an outage is `4503`, never a bypass. That is the intended trade.

## §7 Operator notes — how this was deployed, and how to repeat it

```powershell
# 1. stop the supervised API FIRST: on Windows the running process holds
#    dist-staging/generated/*.node open and the build cannot replace it (EPERM).
node "$env:APPDATA\npm\node_modules\pm2\bin\pm2" stop aria-staging-api

# 2. build the staging artifacts (never `npm run build`, which races the dev watcher)
node scripts/build-staging.cjs api     # -> apps/api/dist-staging
node scripts/build-staging.cjs web     # -> apps/web/.next-staging

# 3. bring both tiers back under pm2
node "$env:APPDATA\npm\node_modules\pm2\bin\pm2" restart aria-staging-api
node "$env:APPDATA\npm\node_modules\pm2\bin\pm2" restart aria-staging-web

# 4. re-run the acceptance (three targets, ~10 s each)
node .tmp-s84-accept.cjs --via=local
node .tmp-s84-accept.cjs --via=edge
node .tmp-s84-accept.cjs --via=ngrok-ws
```

Evidence: `docs/evidence/socket-ticket-auth/acceptance-local.json`, `acceptance-edge.json`,
`acceptance-ngrok-ws.json`, `browser-journey.json`. Harnesses kept for the phase record:
`.tmp-s84-accept.cjs` (acceptance), `.tmp-s84-browser.cjs` (browser attempt), `.tmp-s84-probe.cjs` and
`.tmp-s84-ngrok-probe.cjs` (read-only diagnostics).
