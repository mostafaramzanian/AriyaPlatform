# Phase 7.20B — one live message through the real composer, and the support-ticket duplicate review

**Workspace** `E:\Ariya-Dev\` · **Branch** `ui-redesign` (HEAD `6ebdb4c`) · **Environment** Development
only (`localhost:13000` / `localhost:13001`) · **Runs** Part A `P720B-20261028T044613Z`, Part B
`P720B-B-20261028T045219Z` · **Machine-readable result**
`docs/evidence/phase-7.20b/live-and-review.json` · **New screenshots** 4 files in
`docs/evidence/phase-7.20b/`.

Phase 7.20A closed every question a read-only phase could close and left exactly two open: whether a
newly composed message survives persistence *and* appears in the running UI without a page reload, and
what to do about the two extra support-ticket comments it had found but was forbidden to classify.
This phase does those two things and nothing else. It created **one business record** — the message it
was told to send — and it deleted, edited and acknowledged nothing at all.

Files written by this phase: this report; `docs/evidence/phase-7.20b/**` (new); one **appended** row in
`docs/evidence/phase-7.19/manifest.json` (no 7.19 row rewritten); the regenerated
`docs/evidence/phase-7.19/README.md` (now with a generated "Rows appended after publication" section);
and the temporary harnesses named in §9.

## Verdict at a glance

| # | Question | Verdict | What that rests on |
| --- | --- | --- | --- |
| A1 | Does the composer's own send path persist the message? | **PASS** | `POST /conversations/396f06c3…/messages` → `201`; the message exists once by `clientMessageId` and once by marker, re-read from the API and from Postgres |
| A2 | Does the sender's UI show it without a full-page reload? | **PASS** | `[data-testid="message-row"]` 1 → 2; `performance.getEntriesByType('navigation').length` 1 before and after; exactly **1** POST from that client |
| A3 | Does a *receiving* client get it over the socket? | **PASS for the same identity, in a second browser** — `message.created` carried the same id; **0** POSTs and **0** thread re-reads on that client | its row count also went 1 → 2 |
| A4 | Does a *different* authorized user receive it? | **BLOCKED — no second authenticatable identity exists** (see §4.2) | seed creates one account with a password; the other two members are harness rows with random, unrecorded passwords |
| B1 | Are the two extra ticket comments true duplicates? | **YES — verified by id, body hash, author, visibility; not by "similar text"** | §5.3 |
| B2 | Are they referenced by audit or immutable history? | **NO** — 5 audit rows name the *ticket*; **0** name any comment | §5.4 |
| B3 | Disposition | **KEEP** — the product has no route that deletes a comment, so "cleanup" would be an out-of-band write nobody has authorized | §5.5 |

No module is promoted to a blanket `LIVE E2E PASS`. What is proven is proven for one conversation, one
sender and one event type; §7 says exactly how far each claim reaches.

## §1 What was executed, and with what result

| Command (from `E:\Ariya-Dev`) | Purpose | Result |
| --- | --- | --- |
| `node --check .tmp-720b-live.cjs` | syntax gate before a run that writes | exit `0` |
| `$env:DRY_RUN='1'; node .tmp-720b-live.cjs` | locate the composer and the conversation row **without sending** | `{"composerFound":true,"placeholder":"پیام خود را بنویسید...","formFound":true,"submitFound":true,"submitLabel":"ارسال","submitDisabled":true}` |
| `node .tmp-720b-live.cjs` (detached, log `.tmp-720b-run.log`) | the one live send + both clients + the first Part B pass | `SEND id=4e849f14-8a34-4be9-ba09-18cddbfba7c6 client=91be3fd5-00cd-4f9a-8a6f-38cb3eaf2309 http=201 rowsA=1->2 rowsB=1->2 navA=1 navB=1 postsB=0 getsB=0 framesA=2 framesB=2` — then `FATAL recordedIds is not defined` in Part B (incident 3) |
| `node .tmp-720b-partb.cjs` (log `.tmp-720b-partb.log`) | Part B on its own, so finishing it never repeats the send | `SUMMARY duplicateVerified=true decision=KEEP domRows=4` |
| `node .tmp-720b-manifest.cjs` | append exactly one row to the 7.19 manifest | the appended row is `recordId 4e849f14…`; re-checked read-only by `.tmp-720b-manifest-inspect.cjs` — `before=49 after=50`, no earlier row rewritten (pre-append copy kept as `.tmp-720b-manifest-pre-append.json.bak`) |
| `node .tmp-720b-patch-renderer.cjs` then `node .tmp-719-render-readme.cjs` | generated README disclosure of the appended row | `README.md written: 281 lines, 23993 bytes`; the appended row renders in both the coverage table and the generated disclosure section (re-checked read-only: 49 → 50 manifest rows) |
| `node .tmp-720b-verify.cjs` | re-asserts every claim in this report against the live product and the files (read-only) | **`40 passed, 0 failed`, exit `0`** |

Exit codes are given where a process could report one. The two long runs were launched detached so
that this session's command timeout could not kill them mid-flight; their logs, the artifact and the
screenshots are the record. §8 discloses what went wrong on the way — including a first attempt that
was killed before it could send anything, and a harness bug that threw *after* the send.

## §2 Part A — preflight: what the environment actually was

| Item | Observed value |
| --- | --- |
| API | `http://localhost:13001/api/v1` — `GET /health` → **200** |
| Web | `http://localhost:13000` → **200** |
| Processes | API pid `25056` (`node --enable-source-maps E:\Ariya-Dev\apps\api\dist\main`); web pid `25876` (Next server) |
| Actor | `admin@localhost`, `sub = super-admin-user`, tenant `tenant-test-1` — the only account the seed creates with a known password |
| Screen | `/admin/messages` |

The API pid observed here is **not** the pid Phase 7.20A recorded. This phase restarted, stopped and
reconfigured neither service, and it attributes the difference to nothing: it is simply the process
that was already serving when the phase began. Everything the phase asserts was read from that running
process, so the observation is valid regardless of when the supervisor last cycled it.

| Conversation | Value |
| --- | --- |
| Id | `396f06c3-18cb-4c2f-b944-2466ae87f93f` (`GET /conversations/:id` → 200) |
| Name / type | `DEMO-PLAT-20261028-MSG-GRP` / `GROUP` |
| Members | `super-admin-user`, `4a257bf5-87e7-4a84-a878-5627798d3105`, `1e30dd04-8333-42a0-b8d2-c3f4412c6269` |

**Baseline, observed rather than assumed** (the prompt expects one existing message and says to report
the real value if it differs):

| Baseline | Value |
| --- | --- |
| Messages in the conversation | **1** — `05a8fa0b-29a8-46d8-9c69-5c5a61748156`, `clientMessageId = DEMO-PLAT-20261028-MSG-01`, created `2026-10-28T02:35:41.613Z` |
| Matches the expected baseline | yes |
| `[data-testid="message-row"]`, sender client | 1 |
| `[data-testid="message-row"]`, receiving client | 1 |
| `navigation.length`, both clients | 1 |
| Socket status, both clients | `متصل` (the product's own label for an open socket) |

**The contract this phase tests against** (read from the source, not guessed):

* Transport: a raw WebSocket at `/ws/messaging?token=…` (`@nestjs/platform-ws`; deliberately not
  Socket.IO), one connection per page.
* Server → client events: `connection.ready`, `conversation.subscribed`, `conversation.unsubscribed`,
  `conversation.updated`, `message.created`, `message.read`, `typing.changed`, `presence.changed`,
  `error`.
* Fan-out: `MessagingService.announceMessage` commits the row first, then calls
  `registry.publishToUsers(members, 'message.created', message)` — **every member, including the
  sender**, and each member additionally receives their own `conversation.updated`.
* The composer's own path: `CoreMessagesView.handleSend` sends over **HTTP** (`POST
  /conversations/:id/messages` with a fresh `clientMessageId`) and renders the **server's response**.
  The socket's `message.send` event exists in the contract but this screen does not use it — which is
  why "a row appeared" had to be separated from "the server persisted it" (§3.4).


## §3 Part A — the one send, in five links of a chain

| Step | What the harness did | What was observed |
| --- | --- | --- |
| 1 | opened `/admin/messages` in browser 1 and clicked `[data-testid="conversation-row"]` | rail selected the group; thread heading `DEMO-PLAT-20261028-MSG-GRP`; 1 message row |
| 2 | opened `/admin/messages` in **browser 2** (same identity, own localStorage, own socket) and clicked the same row | 1 message row; socket `متصل`; **no** traffic counters yet — instrumentation starts after this baseline |
| 3 | entered one draft into the real composer (`#message-draft`, keystroke level, verified equal to the intended text, 104 characters) and clicked the form's submit button **once** | submit button became enabled only after the draft existed; exactly **one** POST left the client |
| 4 | waited for the visible row count to move, then let the socket settle | `[data-testid="message-row"]` 1 → **2** on the sender and 1 → **2** on the receiver |
| 5 | re-read the thread from the API and from Postgres | the message exists exactly once by `clientMessageId` and exactly once by marker |

### 3.1 The record

| Field | Value |
| --- | --- |
| Message id | `4e849f14-8a34-4be9-ba09-18cddbfba7c6` |
| `clientMessageId` | `91be3fd5-00cd-4f9a-8a6f-38cb3eaf2309` (generated by the *UI*, taken from the request the page sent) |
| Body | `DEMO-PLAT-20261028-MSG-LIVE-01 پیام زندهٔ فاز ۷.۲۰B — ارسال‌شده از رابط کاربری، بدون بار‌گذاری مجدد صفحه.` (104 characters) |
| Sender / conversation | `super-admin-user` / `396f06c3-18cb-4c2f-b944-2466ae87f93f` |
| Stored `createdAt` | `2026-10-28T04:46:42.290Z` — identical to the conversation's `lastMessageAt`, because both are written in one transaction |
| HTTP status | **201** |
| Read-back | `GET /conversations/:id/messages?limit=50` → **200**, 2 messages; 1 by `clientMessageId`, 1 by marker |
| Request the page itself sent | `{"body":"DEMO-PLAT-20261028-MSG-LIVE-01 …","clientMessageId":"91be3fd5-00cd-4f9a-8a6f-38cb3eaf2309"}` — captured from the browser's own POST, so that key is the UI's, not the harness's |

### 3.2 The frame, verbatim from the receiving client

Both clients received the same `message.created` frame. The payload the receiving browser was handed:

```json
{
  "id": "4e849f14-8a34-4be9-ba09-18cddbfba7c6",
  "conversationId": "396f06c3-18cb-4c2f-b944-2466ae87f93f",
  "senderId": "super-admin-user",
  "clientMessageId": "91be3fd5-00cd-4f9a-8a6f-38cb3eaf2309",
  "createdAt": "2026-10-28T04:46:42.290Z",
  "body": "DEMO-PLAT-20261028-MSG-LIVE-01 پیام زندهٔ فاز ۷.۲۰B — ارسال‌شده از رابط کاربری، بدون بار‌گذاری مجدد صفحه."
}
```

The frame's `id`, `clientMessageId` and `createdAt` are the stored values verbatim. The `body` is shown
in full above for readability: the recorder keeps only the first 100 characters of it, and the stored
body is the same 104-character string as §3.1. The frame's `id` is the id the API read back, so the
frame is not "an event that something happened" — it is the persisted record, delivered.

### 3.3 "No reload" — measured, not asserted

| Measurement | Sender client | Receiving client |
| --- | --- | --- |
| `performance.getEntriesByType('navigation').length` before | 1 | 1 |
| … after | **1** | **1** |
| POSTs to `/conversations/:id/messages` (counted from the moment instrumentation began) | **1** | **0** |
| GETs of that thread after the baseline | **0** | **0** |

A second navigation entry would mean a document reload; there is none on either side. The receiving
client's zeros matter as much as the sender's one: with no POST and no re-read of its own, the row it
rendered can only have arrived through the socket. Neither browser issued a GET after instrumentation
began — the reads that produced §3.1's read-back rows were made by a separate Node client, which is why
they appear in neither counter.

### 3.4 What the sender's own screen could NOT have proven

This is the trap the prompt warns about, and it deserves an explicit answer. A row that appears
immediately after a click proves nothing about persistence if the UI paints optimistically. Here the
product does **not** paint optimistically: `handleSend` awaits the HTTP response and merges *that*
object, so the rendered row is the server's own reply. Three independent observations pin it down:

1. the rendered row text equals the stored body, not the draft;
2. the row count moved only after the `201` (the poll saw 1 row until the response existed);
3. the message is present in a fresh `GET` and in Postgres with the same id the row was built from.

Where the frame matters, then, is the **second** client — which is the next section.

## §4 Part A — the receiving client

### 4.1 Same identity, second browser — PASS

A second browser process (not a second tab: a background tab throttles timers and never fires
`requestAnimationFrame`, which is exactly what stalled an earlier attempt — §8) opened
`/admin/messages` as the same authorized account, selected the same conversation, and was then left
alone. It never sent anything and was never told to re-read.

| Observation | Before the send | After the send |
| --- | --- | --- |
| `[data-testid="message-row"]` | 1 | **2** |
| the 7.19 message still rendered | yes | yes |
| the new marker rendered | no | **yes** |
| POSTs to the thread | 0 | **0** |
| thread GETs after instrumentation | 0 | **0** |
| `navigation.length` | 1 | **1** |
| `message.created` frames carrying `4e849f14…` | — | **1** (plus the sender's own) |

**What this proves:** the server delivered the persisted message to a live client over the socket, and
that client rendered it without any request of its own and without a document reload. The gateway
addresses every tab of every member, so this is genuine delivery — and, because the second client is
the *same* user, it is **not** evidence about a different user's screen. That distinction is the whole
reason §4.2 exists.

### 4.2 A different authorized user — BLOCKED, and here is the exact limitation

The prompt allows a second identity only if one is *already* available, and forbids creating a user or
changing permissions to make the test pass. No second identity is available:

* The conversation's other two members are `4a257bf5-87e7-4a84-a878-5627798d3105`
  (`a-rt64b-mvpryvyx@aria.test`) and `1e30dd04-8333-42a0-b8d2-c3f4412c6269`
  (`m-rt64b-mvpryvyx@aria.test`).
* Those rows were inserted by an earlier phase's test harness, whose helper created users with a
  **random password that was never recorded** — the shared harness library says so in its own header
  (`.tmp-719-lib.cjs`: *"a Prisma insert with a random password"*).
* Their addresses appear nowhere in the repository, so no credential for them is documented anywhere.
  Guessing one is not a test; it is credential guessing, and it would also risk lockout counters and
  audit noise. This phase did not do it.
* `apps/api/prisma/seed.ts:227-250` creates exactly **one** account with a known password
  (`admin@localhost`, override `E2E_SUPERADMIN_PASSWORD`). There is no second seeded identity at all.
* Phase 7.20A reached the same conclusion independently (`PHASE-7.20A-EVIDENCE-RECONCILIATION.md` §10,
  row 3).

**What would unblock it:** a phase whose guardrails permit creating or re-credentialing a
user — either issue a credential for one of those two existing members, or add a Development
participant to this conversation. The assertions are already written: run §4.1's table against a
client authenticated as that second user, and add the refusal side (a non-member attempting to read
the thread) while the harness is there.

**Not claimed:** this phase does **not** claim cross-identity realtime delivery, and it does not
promote the messaging module to a blanket `LIVE E2E PASS`.

## §5 Part B — the two extra comments on ticket `168b1e1b…`, classified

### 5.1 The read path, and what it refused

| Call | Status | Result |
| --- | --- | --- |
| `GET /tickets/168b1e1b-6084-4518-a73b-3d3eb22d82b6` | **200** | `status = RESOLVED`, `trackingNumber = TK-RCY7KG9YTT`, created `02:28:21.927Z`, `updatedAt = 02:32:15.381Z` |
| ↳ `payloadHasCommentsField` | — | **false** — the detail payload carries **no** `comments` field |
| `GET /tickets/…/comments?limit=100` | **200** | **4** rows (2 public replies + 2 internal notes) |
| `GET /tickets?limit=100&scope=all` | **200** | 1 item, and it is this ticket |
| `GET /tickets?search=TK-RCY7KG9YTT` | **422** | the DTO whitelist refuses `search`; **not retried**, exactly as Phase 7.20A recorded |

That second row is the mechanical explanation of the original accident: whoever wrote the 7.19 support
harness guarded their writes on a field the read path never returns. A guard that can never be true is
not a guard. It is also why this phase re-verified everything by primary key instead of by text match.

### 5.2 The four rows, exactly as the server returns them

| # | Comment id | Run that created it | Visibility | Author | Created | Body sha256 (12) | Length | Attachments |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `9b034b89-bc38-472e-bf2d-beb58172ae7c` | **first** run | public reply | `super-admin-user` | `02:28:32.204Z` | `853cd881de40` | 59 | 0 |
| 2 | `d36c8665-7214-4bad-a1ec-1a42ca5d35f6` | **first** run | internal note | `super-admin-user` | `02:28:32.254Z` | `38b0bf5e5afd` | 53 | 0 |
| 3 | `79c96519-9bb7-4a1b-9147-2bc82007670e` | second — *the pair the 7.19 manifest names* | public reply | `super-admin-user` | `02:32:15.332Z` | `853cd881de40` | 59 | 0 |
| 4 | `d54b245c-0e75-47cb-bc76-02d600fa7dc8` | second — *the pair the 7.19 manifest names* | internal note | `super-admin-user` | `02:32:15.357Z` | `38b0bf5e5afd` | 53 | 0 |

Bodies (identical within each pair, character for character):
`DEMO-PLAT-20261028-TKT-01 پاسخ عامل پشتیبانی — متن آزمایشی.` and
`DEMO-PLAT-20261028-TKT-01 یادداشت داخلی (isInternal).`

### 5.3 Duplicate-ness, stated as facts rather than as a resemblance

The pairs are **1 ↔ 3** (public reply) and **2 ↔ 4** (internal note): same body, same author, same
visibility, 223 seconds apart.

| Criterion | Rows 1 vs 3 | Rows 2 vs 4 |
| --- | --- | --- |
| Body sha256 | **equal** (`853cd881de40…`) | **equal** (`38b0bf5e5afd…`) |
| Body length | **equal** (59) | **equal** (53) |
| Author | same | same |
| Visibility | same | same |
| Created in a separate execution | yes — **223 128 ms** apart | yes — **223 103 ms** apart |
| Attachment bound | none | none |

Two runs of one script left these four rows, and the timestamps say so without being asked:

| Gap | Value | What it is |
| --- | --- | --- |
| reply → note, first run | **50 ms** | reply ↔ note, *inside* one execution |
| note (run 1) → reply (run 2) | **223 078 ms** | execution 1 → execution 2 |
| reply → note, second run | **25 ms** | reply ↔ note, *inside* one execution |
| reply (run 1) → reply (run 2) | **223 128 ms** | the gap that defines pair 1 ↔ 3 |
| note (run 1) → note (run 2) | **223 103 ms** | the gap that defines pair 2 ↔ 4 |

Within a run the two rows are *different* comments (one public, one internal — not duplicates). Across
runs they are *identical* comments 223 seconds apart, which is the signature of one script run twice
rather than of two human replies. The classification is therefore unambiguous: **one pair is the record
and the other is a redundant copy of it.** Which pair counts as the copy is not a free choice — it
follows the bookkeeping this evidence chain already published: the 7.19 manifest's `support/tickets`
entry names the **later** pair (`79c96519…`, `d54b245c…`) in `alsoCreated`, and its 7.20A reconciliation
block names the **earlier** pair (`9b034b89…`, `d36c8665…`) as `unrecordedDuplicates`. Nothing recorded
the earlier pair; the manifest recorded the later one. They exist because the harness failed to detect
its own prior run — not because a person posted twice.

One wording residue, disclosed rather than edited: the artifact's
`partB.recommendation.extraPair.classification` still carries the phrase "sub-second timestamp gap"
from criterion v1 (incident 4). The numbers stored beside it — `gapMs` 223 128 and 223 103, plus
`partB.verification.chronology` — are the corrected reading, and this section states it in full.

### 5.4 What references them

| Referent | Count | Detail |
| --- | --- | --- |
| Comments in the table | 4 | confirmed by primary key |
| Attachments bound to a comment | **0** | nothing dangles off the redundant rows |
| Audit rows naming a **comment** id | **0** | none of the four ids appears in any audit row |
| Audit rows naming the **ticket** | **5** | 4 × `ticket.status.change` + 1 × `ticket.update` |
| Notifications referencing a comment | **0** | the ticket's single notification carries `sourceType = ticket`, `sourceId = <ticket>` |
| Ticket status history | 5 transitions, all on the **first** execution | the status chain was *not* duplicated |

The audit trail explains why the damage is confined to comments. The four `ticket.status.change` rows
all sit on the first execution (each with its own `requestId`), where the guard *did* hold, because
status is a field the detail read really returns. The single `ticket.update` on the **second**
execution changed `assigneeId` (`null` → `4a257bf5…`) and `category` (`null` →
`DEMO-PLAT-20261028-cat`) — i.e. the first execution's update had silently not stuck, which is the
same blind spot that let the comments be posted twice. One harness defect, two visible symptoms; the
comments are its louder symptom.

### 5.5 Disposition: **KEEP** — with the alternative written down rather than performed

**Recommendation: keep all four rows, and fix the harness rather than the data.**

1. **There is no in-product way to delete a comment.** Comments are a two-route surface —
   `GET :id/comments` and `POST :id/comments` (`apps/api/src/support/support.controller.ts:159` and
   `:168`) — with no update, acknowledge or delete route. "Deleting the extra two" therefore does not
   mean using the product — it means an out-of-band `DELETE` against the Development database, which
   is a mutation of a customer-facing record made by neither the product nor an authorized process.
2. **Nothing depends on the redundant rows, and nothing is broken by them.** They bind no attachment,
   appear in no audit payload, notify nobody, and alter no status. They are inert noise, visible only
   to whoever opens the ticket.
3. **Immutable history is not the same thing as disposable data.** The rows are trivial; the precedent
   is not. This repository's guardrails treat writes to records as something to be authorized
   explicitly, and a "helpful" delete performed under a review phase is exactly the class of action
   those guardrails exist to prevent. The cost of keeping two junk rows is a slightly confusing
   ticket; the cost of normalising silent data deletion is considerably higher.
4. **If the noise genuinely matters, do it as a decision, not as cleanup.** The correct form is a
   separate, authorized step: (a) name the two redundant rows in the request —
   `9b034b89-bc38-472e-bf2d-beb58172ae7c` and `d36c8665-7214-4bad-a1ec-1a42ca5d35f6`, i.e. the
   **earlier** pair, and *not* the two ids the manifest names; (b) take a targeted backup first (a row-level dump, not
   a database copy); (c) delete by those two primary keys and nothing else (no `body`-based
   `deleteMany`, which would also match the record we intend to keep); (d) re-run §5.1–§5.4 and confirm
   the remaining count is exactly 2, one public and one internal; (e) append the action to the manifest
   so the next phase sees it. **None of this was executed, and none of it should happen without an
   explicit instruction.** Filing it here is what makes the choice reversible — the decision is
   documented either way.

**Not recommended:** editing the duplicated rows' bodies to make them look intentional (that is a
falsified record), or changing their visibility (that risks exposing an internal note).

### 5.6 What Part B did *not* do

No comment, note or ticket was created, edited, acknowledged or deleted to produce this part of the
report; no attachment was touched; no audit or notification row was written. The only writes in the
entire phase are the one message of §3, the manifest append of §9 and this report. Part B's browser
step opened the ticket at `/admin/support/168b1e1b-6084-4518-a73b-3d3eb22d82b6` **read-only**, counted
what the DOM rendered — 4 comment rows, 2 of them internal, each product label appearing twice — and
captured the single screenshot listed in §9. The harness that produced the duplicates is unable to
reproduce them now, by construction: `.tmp-720b-live.cjs` refuses to start at all unless `ALLOW_SEND=1`
is set, so the send path cannot fire a second message by accident.


## §6 Guardrails, and the one side effect this phase caused

| Guardrail (asserted into the artifact, not into prose) | Value |
| --- | --- |
| Services restarted / stopped / reconfigured | 0 / 0 / 0 |
| Product source files changed | 0 |
| Users or permissions created, changed or re-credentialed | 0 |
| Historical audit rows or outbox rows touched | 0 |
| Phase 7.15 collection interfered with | no |
| Credentials written into the artifact | no |
| Existing records deleted | **0** |
| Existing records edited | **0** |
| Messages created by this phase | **1** (the one it was asked to send) |

**The side effect, declared before it happened and measured after.** Sending a message through this
product also creates **one in-app notification per member who is currently offline**, via
`MessagingService.announceMessage` → `NotificationService.createForUser`. The 7.19 message had already
produced exactly two such rows, so the preflight took the count as a baseline; the send produced exactly
two more — one per offline member, each of them pointing at *this* message:

| Notification id | Recipient | `type` | `sourceType` / `sourceId` | Title | Created |
| --- | --- | --- | --- | --- | --- |
| `43f94fa0-2e6e-4593-8c5c-300dc383365e` | `1e30dd04-8333-42a0-b8d2-c3f4412c6269` | `INFORMATION` | `messaging.message` / `4e849f14…` | `پیام جدید` | `04:46:42.387Z` |
| `20acd371-549c-46d9-ba94-78fa7dec1643` | `4a257bf5-87e7-4a84-a878-5627798d3105` | `INFORMATION` | `messaging.message` / `4e849f14…` | `پیام جدید` | `04:46:42.387Z` |

Both recipients are the two members with `lastReadAt = null`, which is consistent with "offline", and
the sender got none. Two columns say two different things here, which is why both are printed: the
product's notification *class* is `type = INFORMATION`, while `sourceType = messaging.message` plus
`sourceId = <message id>` is what ties the row to this send — 97 ms after the message was committed. Both
rows are unread (`readAt = null`) and were not touched by any phase since.

This is the product's own behaviour, not something the harness injected: the harness only counted rows
before and after. It is recorded here because an evidence report that quietly omits its own side
effects is worth less than one that states them.

## §7 Module status after this phase

| Capability | Status after 7.20B | Reach of the claim |
| --- | --- | --- |
| Composer send persists the message | **PROVEN** | one conversation, one sender, one message, Development |
| Composer send renders without a page reload | **PROVEN** | both browsers; `navigation.length` stayed 1 |
| Server → client `message.created` delivery | **PROVEN** | second live client received the persisted record's id |
| Receiving client renders without its own request | **PROVEN** | 0 POSTs, 0 thread reads on the receiver |
| Cross-user (different identity) delivery | **OPEN** — no second authenticatable identity (§4.2) | assertions written, not runnable today |
| Message send over the socket (`message.send`) | **NOT COVERED** — declared in the contract, unused by this screen | — |
| Read receipts / unread badges | **OBSERVED, NOT ASSERTED** — `message.read` frames appeared in both clients; this phase made no claim about the badge state | — |
| Ticket comment duplication | **CLASSIFIED** — two records + two redundant copies; disposition `KEEP` (§5.5) | no data touched |
| Ticket lifecycle transitions with audit | **OBSERVED** — 4 × `ticket.status.change` + 1 × `ticket.update`, each with `oldValue`/`newValue` and a `requestId` | — |

The messaging module is **not** promoted to a blanket `LIVE E2E PASS`: one row of the table above is
still open, and it is the row that would matter most to a real second participant.

## §8 Operational incidents, in full

Four things went wrong while producing this evidence. All four are recorded verbatim in the artifact's
`incidents` array, with what proved each one changed no data.

1. **The first live attempt was killed by the terminal's 30-second command limit** — after both
   baselines, before any send. Nothing was sent, which is what makes it harmless: the conversation was
   re-read immediately afterwards and still held exactly one message (`05a8fa0b…`, created
   `02:35:41.613Z` by 7.19).
2. **The second attempt stalled silently.** The harness opened two *tabs of one browser*; the second
   tab became foreground, which made the first tab hidden, and Puppeteer's actionability checks poll
   with `requestAnimationFrame` — which never fires in a hidden tab. Nothing threw; the process simply
   stopped after its baseline. Fix: **two separate browsers** (each with its own foreground tab) and a
   hard deadline on every browser step, so that a stall surfaces as a *named failure* rather than as
   silence. The database was read *before* the stalled process was stopped: one message, two
   notifications, four comments — unchanged.
3. **The live harness threw `recordedIds is not defined` *after* its send.** An editing mistake had
   left Part B's declarations scoped inside a `try` block while the code that used them sat outside
   it. The send had already completed and been recorded, so nothing was wrong with Part A — but a
   rerun to finish Part B would have sent a **second** message. Fix: the stray `try/finally` tail was
   moved back, Part B was split into its own re-runnable file (`.tmp-720b-partb.cjs`), and
   `.tmp-720b-live.cjs` now refuses to start unless `ALLOW_SEND=1` is set. A phase that must never
   repeat its own write should make the repeat impossible, not merely unlikely.
4. **The criterion for "true duplicate" was written wrong twice, and the data corrected it both
   times.** Version 1 required the two members of a pair to be sub-second apart — that is the gap
   between the reply and the note of *one* execution, not between two executions. Version 2 required a
   single pair to contain *both* extra ids — impossible, because the two extras are a reply and a note,
   and each belongs to a different pair. The criterion now rests on body hash + length + author +
   visibility + attachment count + audit references, and pairs **each** extra id with a recorded id
   inside that id's own pair. The 223-second separation is *recorded as the measurement* that proves
   two executions rather than being used as a filter that hides them. No data changed in any of this —
   only the reading of it.

Incident 4 is the one worth keeping. Both wrong criteria were plausible and both would have produced a
confident, false answer — one by reporting "no duplicates", the other by reporting an impossible shape.
What caught them was cross-checking each criterion against the raw rows, which is why §5.3 lists hashes
and gaps instead of the word "identical".

## §9 Artifacts

| Artifact | What it holds | Size |
| --- | --- | --- |
| `docs/evidence/phase-7.20b/live-and-review.json` | the whole run: `runId P720B-20261028T044613Z`, `partBRunId P720B-B-20261028T045219Z`, the preflight, both browsers' counters, the checks object of §3, Part B's hashes/gaps/references, the four incidents, the guardrails | 45 327 B |
| `…/messaging/01-sender-before-send.png` | the 7.19 message alone in the sender's thread (the baseline, as a human sees it) | 40 757 B |
| `…/messaging/02-sender-after-send.png` | the marker message rendered under it, no reload, composer cleared | 41 406 B |
| `…/messaging/03-recipient-after-send.png` | the same row in the **second browser**, which posted nothing | 41 565 B |
| `…/support-tickets/01-comment-rows-read-only.png` | the ticket's four comment rows as the UI renders them, read-only | 303 052 B |
| `docs/evidence/phase-7.19/manifest.json` | one **appended** row for this phase (49 → 50 rows, no earlier row rewritten); the pre-append copy is `.tmp-720b-manifest-pre-append.json.bak` | — |
| `docs/evidence/phase-7.19/README.md` | regenerated by `.tmp-719-render-readme.cjs` (281 lines and 23 993 characters by the renderer's own metric; 26 741 bytes on disk in UTF-8) with a generated **"Rows appended after publication"** section so the appended row is disclosed instead of silently altering the published table | — |
| this report | the narrative, and the links between the rows above | — |

Each page was captured with its own product text intact, so the screenshots can be checked against the
UI's own Persian labels rather than against the harness's notes. The 7.19 manifest row and README were
touched by this phase, and both changes are additive: no existing 7.19 row was rewritten, reordered or
re-identified, and the renderer patch that adds the disclosure section is kept as
`.tmp-720b-render-readme-pre-patch.cjs.bak` so the change is reviewable.

The temporary harnesses, in the order they are meant to be used:

| File | Purpose |
| --- | --- |
| `.tmp-720b-preflight.cjs` | prints environment, conversation, baseline and the socket contract; **writes nothing** |
| `.tmp-720b-live.cjs` | the live run. **Refuses to start without `ALLOW_SEND=1`.** `DRY_RUN=1` locates the composer and stops before typing |
| `.tmp-720b-partb.cjs` | Part B alone — the read-only half, re-runnable as many times as needed |
| `.tmp-720b-verify.cjs` | re-asserts this report's checkable claims; `40 passed, 0 failed` needed for exit `0` |
| `.tmp-720b-manifest-inspect.cjs`, `.tmp-720b-notif-check.cjs`, `.tmp-720b-comment-body-check.cjs` | read-only proof that the manifest was appended to and not rewritten, the exact notification rows §6 quotes, and that §5.2's two bodies are the stored ones character for character |
| `.tmp-720b-fix-report.cjs` | applies the report's four wording corrections as literal, single-occurrence replacements and prints the line each one landed on; idempotent |
| `.tmp-720b-db.cjs`, `.tmp-720b-audit-detail.cjs` | read-only Prisma access, including §5.4's audit detail |
| `.tmp-720b-check.cjs`, `.tmp-720b-probe.cjs` | small inspectors used while the harness was being built |
| `.tmp-720b-manifest.cjs`, `.tmp-720b-patch-renderer.cjs` | the append-only manifest row and the README disclosure patch, each with a `.bak` |
| `.tmp-720b-run.log`, `.tmp-720b-partb.log` | unfiltered logs, including the failure of incident 3 |

## §10 Reproduction recipe

1. Have the Development stack running on `:13000` / `:13001` and confirm it with the health routes.
   This phase used the processes that were already running; it started nothing and restarted nothing.
2. `node .tmp-720b-preflight.cjs` — must show one existing message and `matchesExpectation: true`.
3. `$env:DRY_RUN='1'; node .tmp-720b-live.cjs` — must find the composer, the form and the submit button
   with the submit still disabled (an empty draft).
4. `$env:ALLOW_SEND='1'; node .tmp-720b-live.cjs` — **the only step that writes.** Run it once. If the
   browser steps need more than the terminal's ~30-second command budget, launch it detached and read
   `.tmp-720b-run.log`; the guard is what makes a repeat attempt fail loudly instead of sending twice.
5. `node .tmp-720b-partb.cjs` and then `node .tmp-720b-verify.cjs` — the second must end with
   `40 passed, 0 failed`.
6. To re-run this from scratch, **change the marker** (`DEMO-PLAT-20261028-MSG-LIVE-01`) and the run id
   first, so a second message can never be mistaken for the one recorded here.

## §11 What a reader should take away

* **The messaging send path works end to end, and the proof is a chain, not a screenshot.** The
  `clientMessageId` the *page* generated appears in the row Postgres stored, in the frame the other
  browser received, and in the row that browser painted — with zero requests of its own.
* **"Live" was measured twice over.** Not by watching pixels, but by `navigation.length` staying at 1
  and by counting the one POST that existed and the zero that existed elsewhere.
* **One claim is deliberately left open.** Cross-identity realtime delivery is unproven because no
  second authenticatable identity exists, and inventing one was out of bounds. The assertions are
  written for whoever can supply that identity.
* **The two extra ticket comments are redundant copies, and they stay.** They are provably the same
  body, from the same author, in the same visibility, created 223 seconds apart by a re-run of a
  harness whose guard tested a field the API never returns. The product offers no comment deletion, so
  removing them would be an unauthorized out-of-band write; §5.5 records the exact, reversible
  procedure if someone with authority decides the noise is worth a write.
* **The harness was fixed as a result.** The live path now requires `ALLOW_SEND=1`, and Part B was
  split out so that finishing a review can never mean repeating a write. Two wrong duplicate criteria
  were caught by the data and are documented rather than quietly replaced.




