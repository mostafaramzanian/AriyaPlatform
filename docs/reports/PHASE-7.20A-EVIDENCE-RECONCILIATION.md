# Phase 7.20A — Phase 7.19 evidence reconciliation

**Workspace** `E:\Ariya-Dev\` · **Branch** `ui-redesign` (HEAD `6ebdb4c`) · **Environment** Development
only (`localhost:13000` / `localhost:13001`) · **Run** `P720A-20261028T040236Z` ·
**Machine-readable result** `docs/evidence/phase-7.20a/reconciliation.json` (11,998 bytes) ·
**New screenshots** 7 files in `docs/evidence/phase-7.20a/`.

This phase resolved the inconsistencies found while inspecting the Phase 7.19 evidence archive. It
created **no business record, no user and no permission**, deleted nothing, and changed no product
source, schema, migration, role or runtime configuration. The only files it wrote are: this report,
`docs/evidence/phase-7.20a/**` (new), the regenerated `docs/evidence/phase-7.19/README.md`, and
additive `reconciled` metadata inside `docs/evidence/phase-7.19/manifest.json`.

## Verdict at a glance

| # | 7.19 claim that was checked | Verdict now | What changed |
| --- | --- | --- | --- |
| 1 | messaging: message stored, UI showed an empty thread | **Read path PASS** — the message renders; the empty thread was a harness interaction artifact | explains `messaging/02-conversation.png`; **realtime merge still unproven** |
| 2 | support: `listHttpStatus: 422` on a "visually verified" row; replies looked duplicated | **422 is a harness query error**; the duplication is **real data — 4 comment rows** | 422 explained, both duplicate ids recorded |
| 3 | blog: post `PUBLISHED`, no public screenshot | **PASS** — the public route renders it, anonymously too | new public-route evidence |
| 4 | financial: `markerVisible: false` | **Located by id**; the register has no marker field and refuses `limit` | safe locate recipe documented |
| 5 | packaging: paths, credential in README, "every write ended in a record" | **Fixed** — README regenerated from source | credential removed from all generated evidence |
| 6 | screenshot inventory | **3 unreferenced, 3 byte-identical groups, 0 missing** | computed inventory is now part of the README |

## §1 What was executed, and with what result

| Command (from `E:\Ariya-Dev`) | Purpose | Result |
| --- | --- | --- |
| `node --check .tmp-720a-reconcile.cjs` | syntax gate before the run | exit `0` |
| `node .tmp-720a-reconcile.cjs` (detached, log `.tmp-720a-run.log`) | lanes 1–4: messaging, support, blog, financial | log ends with `RECONCILIATION WRITTEN … run=P720A-20261028T040236Z`, no `FATAL` line |
| `node .tmp-720a-financial.cjs` (log `.tmp-720a-fin.log`) | re-reads the register with the parameter the route documents | `FINANCIAL limit=422 pageSize=200 items=3 row=true title="صدور چک برای تنخواه" searchTitle=200 searchMarker=200 uiRows=3 link=1` |
| `node .tmp-720a-badge.cjs` | DOM truth for the ticket status badge | badge text `حل‌شده`, i.e. `RESOLVED` — the API value |
| `node .tmp-720a-annotate.cjs P720A-20261028T040236Z` | additive `reconciled` metadata on 6 manifest rows | exit `0`, 49 rows preserved |
| `node .tmp-719-render-readme.cjs` | regenerate the 7.19 README from the manifest | `README.md written: 250 lines, 21693 bytes` |
| `node .tmp-720a-verify.cjs` | re-reads every reconciliation claim from the live API | **`12 passed, 0 failed`, exit `0`** |

Two honest notes about exit codes. The lane script ran detached from the shell, so its process exit
code was not captured; its final statement (which writes `reconciliation.json`) did run, and the file
plus the log are the record. Everything that could be given an exit code — syntax checks, the
annotation, the re-render and the 12-assertion verifier — exited `0`.

## §2 Messaging — the empty thread was a harness artifact, and the message is visible

**Question.** 7.19 recorded `messagesHttpStatus: 200`, captured the `message.created` frame, and yet
`messaging/02-conversation.png` showed «در این گفت‌وگو پیامی وجود ندارد».

**What the product holds** (read now: `GET /conversations/396f06c3…`, `GET …/messages?limit=50`):

| field | value |
| --- | --- |
| conversation | `396f06c3-18cb-4c2f-b944-2466ae87f93f`, `GROUP`, name `DEMO-PLAT-20261028-MSG-GRP` |
| members | `super-admin-user`, `4a257bf5-87e7-4a84-a878-5627798d3105`, `1e30dd04-8333-42a0-b8d2-c3f4412c6269` |
| messages | **1** — `05a8fa0b-29a8-46d8-9c69-5c5a61748156`, created `2026-10-28T02:35:41.613Z` |
| `lastMessageAt` | `2026-10-28T02:35:41.613Z` — identical to the message's own timestamp |
| HTTP | conversations `200`, messages `200` |

**What the UI shows now** (`/admin/messages`, evidence `phase-7.20a/messaging/01`, `…/02`):

| observation | on load | after a real click on `[data-testid="conversation-row"]` |
| --- | --- | --- |
| rail rows | 1, `aria-current="true"` on the group | 1, selected row = the group |
| thread heading (`<h2>`) | `DEMO-PLAT-20261028-MSG-GRP` | same |
| `[data-testid="message-row"]` | **1** | **1** |
| message body rendered | **yes** | **yes** |
| «در این گفت‌وگو پیامی وجود ندارد» | absent (0 occurrences) | absent (0 occurrences) |
| socket status | «متصل» (connected) | — |
| frames received in-browser | `message.read` ×2, `conversation.updated` ×2 | — |
| `performance…('navigation').length` | **1** — no full-page reload | **1** |

**Root cause, stated exactly.** `CoreMessagesView` renders the thread panel whenever the rail is
non-empty, but the message list is keyed on `activeId`, set (a) by the initial rail load
(`setActiveId(items[0]?.id ?? null)`) and (b) by a click on the row **button**. In the 7.19 pass:

1. the page was opened while the identity had **no conversations**, so `activeId` stayed `null`;
2. the conversation was then created over HTTP and arrived live through `conversation.updated`, so the
   rail rendered — including the message body in the row preview — while `activeId` remained `null`;
3. the harness "click" was `querySelectorAll('button,a,li,div')` + `textContent.includes(name)` +
   `children.length < 8`, which selects an **inert ancestor** (`div`/`li`) ahead of the row `button` in
   document order; clicking it runs no handler, so `setActiveId` never fired;
4. with `activeId === null` and `messages.length === 0`, the panel rendered the empty-thread copy.

The frame evidence in 7.19 was real — `message.created` did reach the browser — but the component
merges a frame **only for the active conversation** (`onMessage` compares with `activeIdRef.current`).
So nothing was lost and nothing was stale: that screenshot documented the harness's click, not a
product read-path defect.

**Two genuine product observations worth a separate authorized look** (no source was touched here):

* when a conversation arrives while none is selected, the panel says «در این گفت‌وگو پیامی وجود ندارد»
  for a conversation the user never selected;
* a conversation that arrives over realtime is inserted into the rail but not auto-selected.

**Remaining gap.** `message.created` → **visible** merge without a reload is still unproven for
messaging, because proving it needs an event and this phase was forbidden to create one. What is now
proven: the message is visible, the socket is connected and receives frames in the browser, and the
thread renders without a page reload. Closing the gap is §10 item 1.

## §3 Support ticket — the duplication is real data, and the 422 is a harness query error

### 3.1 The 422 in the manifest is the status of a query the product rejected — correctly

| request | status | body |
| --- | --- | --- |
| `GET /tickets?search=TK-RCY7KG9YTT` | **422** | `{"code":"VALIDATION_FAILED", … "property":"search","constraints":{"whitelistValidation":"property search should not exist"}}` |
| `GET /tickets?limit=100&scope=all` | **200** | 1 item, `containsTicket: true` (the demonstration ticket) |
| `GET /tickets/168b1e1b-…` | **200** | `status: RESOLVED` |

`TicketQueryDto` whitelists `{cursor, limit, scope, status, type, priority}` under
`forbidNonWhitelisted` (`apps/api/src/support/dto/ticket-query.dto.ts`), so `search` is refused as a
**query parameter**. The 422 was produced by `.tmp-719-rebuild-manifest.cjs:64` — and its own fallback
two lines later is the proof that the record was fine: when the search returned nothing, the script
called `GET /tickets` (200) and found the ticket there, then stored the *failed search's* status in
`verification.listHttpStatus`. It never described the ticket's state or a failed list read: the
whitelisted list read answers 200 and contains the record. The row now carries
`listHttpStatusExplanation` beside the untouched original value.

### 3.2 Four comment rows exist, not two — and here is why

| comment id | kind | created (UTC) | recorded by 7.19? |
| --- | --- | --- | --- |
| `79c96519-9bb7-4a1b-9147-2bc82007670e` | public reply | `2026-10-28T02:32:15.332Z` | **yes** (`alsoCreated`) |
| `d54b245c-0e75-47cb-bc76-02d600fa7dc8` | internal note | `2026-10-28T02:32:15.357Z` | **yes** (`alsoCreated`) |
| `9b034b89-bc38-472e-bf2d-beb58172ae7c` | public reply | `2026-10-28T02:28:32.204Z` | no |
| `d36c8665-7214-4bad-a1ec-1a42ca5d35f6` | internal note | `2026-10-28T02:28:32.254Z` | no |

The DOM agrees with the API exactly: `[data-testid="ticket-comment"]` = **4**, of which
`[data-internal="true"]` = **2**; the public body renders 2× and the internal body 2×. So the
duplication was not a rendering artifact — the ticket genuinely holds two replies and two notes.

**Root cause.** `.tmp-719-run-core.cjs` guards its writes with
`comments0.includes('…-TKT-01 پاسخ')`, but it builds `comments0` from `GET /tickets/:id`, a payload
with **no `comments` field** (`detailPayloadHasCommentsField: false`). The guard was therefore always
true, and a second execution of that script — the re-run that followed the manifest's BOM incident —
posted a fresh pair. Four minutes separate the two pairs, which matches that history.

**Nothing was deleted.** Both unrecorded ids are now listed in the manifest row's `reconciled` block so
that a later, explicitly authorized cleanup can act on exact ids rather than on a guess.

### 3.3 The status badge is correct — checked, not eyeballed

At screenshot scale the badge reads like the CLOSED label, so it was measured instead of trusted. The
leaf element inside the ticket card renders **`حل‌شده`** (`RESOLVED`), which matches
`GET /tickets/…` and a history of `NEW → TRIAGED → ASSIGNED → IN_PROGRESS → RESOLVED` with no CLOSED
entry. The only «بسته‌شده» on the page is the **available transition button**
(`[data-testid="ticket-transitions"]` → one button, «بسته‌شده»), which is the correct next state for a
resolved ticket. No product defect here; the earlier reading was a misread of a small glyph, and this
subsection exists so the record says which is true.

## §4 Blog — the published post is genuinely on its public route

| check | result |
| --- | --- |
| `GET /blog/demo-plat-20261028-post-01` **with** token | `200`, `status: PUBLISHED`, slug matches |
| `GET /blog/demo-plat-20261028-post-01` **anonymous** | `200` — the route is `@Public()` and serves it |
| `GET /blog?limit=50` | `200`, **1** item = this post (public list) |
| anonymous public list | `200`, `items=1`, `slugs=demo-plat-20261028-post-01` |
| anonymous `GET /blog/admin` | **`401`** — the management surface stays closed |
| `GET /blog/admin/b8d9f84f-be0e-49f2-ab1c-bba1afc6856d` | `200` |
| UI `/blog/demo-plat-20261028-post-01` | heading = the post title, body present, marker present, «یافت نشد» = 0 |

New evidence: `docs/evidence/phase-7.20a/blog/04-blog-public-post.png` — the public marketing layout
rendering `DEMO-PLAT-20261028-POST-01 پست نمایشی فاز ۷.۱۹`, dated ۶ آبان ۱۴۰۵, with its body text. The
capture was taken with the session present, so the anonymous property above was proven at the API
level rather than in the screenshot; both are recorded because they are different claims.

The 7.19 `blog/01-before.png` and `blog/03-after-publish.png` remain byte-identical — that pair is the
**admin** screen filtered to DRAFT after publishing, which is correctly empty. Nothing about the post
was changed, and it was not republished to produce this evidence.

## §5 Financial — how to find the row, and why the register shows no marker

| request | status | what it proves |
| --- | --- | --- |
| `GET /financial/check-requests?limit=50` | **422** | `{"property":"limit","constraints":{"whitelistValidation":"property limit should not exist"}}` |
| `GET /financial/check-requests?pageSize=50` | **200** | **3** rows, the demonstration request among them |
| `GET …?search=صدور چک برای تنخواه&pageSize=50` | **200** | returns **all three** rows — the title is not unique |
| `GET …?search=DEMO-PLAT-20261028&pageSize=50` | **200** | `items: []` — the register has no marker-bearing field to match |
| `GET /financial/check-requests/27a2fd02-…` | **200** | the record itself |
| `GET …/27a2fd02-…/available-actions` | **200** | read-only action probe |
| UI list → one row link | `[data-testid="financial-check-link-27a2fd02-…"]` = 1 | the row is clickable and identified |
| UI detail `/admin/financial/check-requests/27a2fd02-…` | id fragment rendered | the detail route resolves the record |

**Why `markerVisible: false` was true and is not a defect.** `CreateCheckRequestDto` declares no title
and no marker field, so all three rows carry the same generic title («صدور چک برای تنخواه») and a
title search cannot separate them. The phase marker does survive — inside `projectReference`
(`DEMO-PLAT-20261028-PRJ-01`), which the verification script asserts and which the detail page renders.

**Safest way to locate the row** (no stage change, no invented value): open the register, then either
(a) follow `financial-check-link-27a2fd02-4891-4614-acf4-45a760de382c` directly, or (b) search the title
and pick the row whose detail shows `projectReference = DEMO-PLAT-20261028-PRJ-01`. Everything the
phase proved about this record is a read; its stage was not advanced and no money field was filled.

New evidence: `financial-check-requests/03-register-locate.png`,
`…/04-register-search-result.png`, `…/05-detail-reconciled.png`.

## §6 Screenshot inventory (computed, not asserted)

The README now renders this table from the filesystem and the manifest at build time, so it cannot
drift. Current values for `docs/evidence/phase-7.19/`:

* **70** PNG files in **18** directories, 17.62 MB;
* **67** distinct paths referenced by a manifest row, **0** referenced paths missing from disk;
* **3** files referenced by no row:
  `hr-leave/01-before.png`, `hr-leave/02-after-create.png` (the superseded first attempt, captured
  before the leave-request refusal), and `messaging/01-list.png` (rewritten by the second core pass
  under the same file name);
* **3** byte-identical groups (SHA-256 equal — the same screen captured twice):
  `blog/01-before.png == blog/03-after-publish.png`,
  `calendar/01-month.png == calendar/02-after-create.png`,
  `messaging/01-list.png == messaging/02-after-send.png`;
* **today's session touched no PNG**: after 07:00 only `manifest.json` (annotated) and `README.md`
  (regenerated) changed in that directory.

The calendar pair is byte-identical **by design**: the reminder is created for a moment about a minute
ahead and does not alter the month grid, so the second capture is the same screen; the firing is proven
by the notification whose `sourceId` names the reminder, not by that pair. The manifest rows for
calendar and hr-leave now say so.

Phase 7.20A's own artifacts (`docs/evidence/phase-7.20a/`):

| file | bytes | sha256 (first 16) |
| --- | --- | --- |
| `messaging/01-messaging-thread-onload.png` | 40,757 | `4C9D66C3D61BB04A` |
| `messaging/02-messaging-thread-after-click.png` | 40,757 | `4C9D66C3D61BB04A` |
| `support-tickets/03-ticket-detail-reconciled.png` | 303,052 | `040B78D4CC27E6A1` |
| `blog/04-blog-public-post.png` | 82,307 | `8C56F0608FC34BEB` |
| `financial-check-requests/03-register-locate.png` | 58,550 | `DECD3963D0BF46D2` |
| `financial-check-requests/04-register-search-result.png` | 61,743 | `4DCCFC81F1ABFE06` |
| `financial-check-requests/05-detail-reconciled.png` | 243,145 | `BC4B49F9F9B70D45` |
| `reconciliation.json` | 11,998 | — |

The two messaging captures are byte-identical **because the state is the same**: the rail auto-selects
the only conversation, so the explicit click lands on the already-selected thread. They are kept as two
files because they answer two questions (does the page load settled, and does the click path work).

## §7 README corrections — generated, never hand-typed

`docs/evidence/phase-7.19/README.md` is produced by `.tmp-719-render-readme.cjs` from the manifest. Three
corrections were made **in the generator** and the file re-rendered (`250 lines, 21,693 bytes`):

1. **The sentence that claimed every attempt ended in a record.** The old fallback line read
   *"Every attempted write ended in a record: nothing is left unresolved."* That conflated two different
   things. It now states precisely: the table lists only attempts that ended with **no record and no
   stated reason**; every attempt either produced a retained record (re-read from the server) or was
   **refused by the product for a stated reason**, and each refusal is quoted in *What the product
   refused, and why that matters* — "a refusal is not a record".
2. **A path convention section** that makes the manifest usable both in the repository and in a
   standalone extraction: `docs/evidence/phase-7.19/<module>/<file>.png` in the repo,
   `phase-7.19/<module>/<file>.png` from an archive rooted at that folder, and
   `evidence/phase-7.19/<module>/<file>.png` from an archive that keeps a leading `evidence/`. Only the
   prefix differs; the tail is identical, so an unresolved link names its own extraction shape.
3. **A computed screenshot inventory** (§6 above), including the unreferenced files and the
   byte-identical groups, phrased so that it can never be read as "every file is referenced".
4. **A generated reconciliation section.** The README now renders, from the manifest's own
   `reconciled` fields, one line per row this phase re-checked — verdict, run id and the new evidence
   files — so a reader of the 7.19 package learns about the corrections without being told to look
   elsewhere. Six rows appear there (five `reconciled`, plus `hr-leave` via `unreferencedEvidence`).

## §8 Security — the credential in the README

**What was there.** The "How to re-verify any row" snippet published the Development login literally:
`$body = '{"email":"admin@localhost","password":"…"}'` (README line 142 before this phase).

**What was done.**

* the generator now emits a placeholder plus an environment read:
  `$env:ARIYA_DEV_PASSWORD = '<your Development password>'` and
  `@{ email = 'admin@localhost'; password = $env:ARIYA_DEV_PASSWORD } | ConvertTo-Json -Compress`;
* the README was regenerated, and a scan of **every file** under `docs/evidence/phase-7.19/` and
  `docs/evidence/phase-7.20a/` for the literal now returns **0 hits**;
* `.tmp-719-lib.cjs` reads `ARIYA_DEV_PASSWORD` (then `PROBE_PASSWORD`) before its fallback, and never
  logs the value.

**What it is — stated without alarm and without softening.** The value is the **seeded Development
default**, not a unique secret: `apps/api/prisma/seed.ts:229` defaults to it, `git grep` finds it in
**~45 tracked files** (e2e specs, QA scripts, reporting fixtures), and `LoginForm.tsx:81` prints it as a
hint on the login screen. It is also present in **5 untracked harness files** at the repository root
(`.tmp-719-lib.cjs`, `.tmp-719-probe-authz.cjs`, `.tmp-719-probe-identity.cjs`,
`.tmp-719-probe-second-identity.cjs`, `.tmp-w4f-http-smoke.cjs`) — all `??` in `git status`, none of them
part of the evidence package.

Consequences, honestly:

* the ZIP published a credential in a document, which is bad hygiene for anything shared outside the
  Development group — fixed for the evidence package;
* it did **not** expose a production secret, and nothing in this phase could have: the value is already
  public in the repository and in the login UI;
* **rotating it is not a Phase 7.20A action.** It would mean changing the seed default and every test
  fixture that depends on it — a product/test decision with its own blast radius. If this archive is
  going to anyone outside the Development team, do that as a separate authorized change, and treat the
  value as disclosed until then.

## §9 Module status after reconciliation

Statuses use the vocabulary of the Phase 7.20 brief. None of them is promoted on the strength of a
screenshot alone.

| module | 7.19 status | 7.20A status | why |
| --- | --- | --- | --- |
| messaging | PERSISTED + VISUALLY VERIFIED | **PERSISTED + LIVE READ PASS; realtime merge NOT VERIFIED** | message renders on the real route, socket connected, no reload — but no event was produced |
| support/tickets | PERSISTED + VISUALLY VERIFIED | **PERSISTED + LIVE READ PASS** (with a documented duplicate-comment defect) | detail renders 4 rows as persisted; 422 explained |
| blog | PERSISTED + VISUALLY VERIFIED | **PERSISTED + LIVE READ PASS (public route, anonymous included)** | public detail/list `200`, admin `401` anonymous |
| financial | PERSISTED + VISUALLY VERIFIED | **PERSISTED + LIVE READ PASS (located and opened)** | register row + detail + actions read; no stage change |
| calendar | PERSISTED + VISUALLY VERIFIED | **PERSISTED + LIVE READ PASS (firing proven by its notification)** | identical capture pair explained |
| hr-leave | PERSISTED (type only) | **BLOCKED at the request step, by design** | `409` fail-closed routing; no manager on the employment record |
| everything else in 7.19 | PERSISTED + VISUALLY VERIFIED | unchanged — **not re-tested** | the brief forbade repeating 7.19 persistence checks without a failure hypothesis |

No module reaches `LIVE E2E PASS` in this phase, because none of them was exercised end-to-end with a
**fresh event** delivered to an **authorized recipient** and **repainted without reload**. That is the
next phase's job, and §10 says exactly what it must produce.

## §10 Remaining gaps, with one concrete next action each

| # | gap | why it is still open | next action (single, concrete) |
| --- | --- | --- | --- |
| 1 | `message.created` → visible thread update without reload (messaging) | no message may be created in a reconciliation phase | in Phase 7.20 proper: open `/admin/messages` on the group thread, send **one** UI-composed message marked `DEMO-PLAT-…-MSG-02`, and assert `[data-testid="message-row"]` goes 1 → 2 with `navigation.length` still 1; append the new arrangement to the manifest |
| 2 | duplicate ticket replies/notes (2 extra rows) | deleting evidence is forbidden here | decide explicitly: either keep them as a documented fixture duplication, or authorize a targeted cleanup of exactly `9b034b89…` and `d36c8665…` — never by text matching |
| 3 | recipient-side realtime for all modules | one authenticatable identity (`admin@localhost`) exists; the other participants are seeded rows without credentials | authorize a second Development identity (or credentials for `4a257bf5…` / `1e30dd04…`) in a phase that is allowed to create users, then assert the receiving side and the refusal side |
| 4 | messaging UX: realtime-arrived conversation is not auto-selected, and the empty-thread copy renders when nothing is selected | product decision, not an evidence problem | file it as a UI follow-up; a one-line fix (`{activeId ? thread : select-prompt}`) plus auto-select on first arrival, in a source-authorized phase |
| 5 | duplicate comment writes in the harness | the guard reads a field the detail payload does not return | if a harness ever posts again: guard on `GET /tickets/:id/comments`, and add an assertion that the count did not grow |
| 6 | credential literal in 5 untracked harness files + ~45 tracked files | changing the seed default is out of scope | rotate as a separate authorized change if the archive leaves the Development group; until then treat the value as disclosed |

Two things this phase deliberately did **not** do: it did not promote any module to `LIVE E2E PASS`, and
it did not "fix" the evidence by deleting or re-capturing a 7.19 screenshot.

## §11 Operational incident during this phase — disclosed in full

While cleaning up two detached script instances, this session ran
`Stop-Process -Id 21208,21092 -Force` on the assumption that both pids were harness processes. **Pid
21208 was the API server**, not a harness: the pino log records its own id in every entry
(`{"pid":21208,…}`), and the last entries it served were this phase's own reads at 07:26:10. Killing it
made `GET /api/v1/health` unreachable, and `nest start --watch` does not respawn a killed child without a
file change, so the API stayed down.

* **Impact on data:** none. The incident killed a process, not a transaction; no record was written,
  changed or lost, and the database was never touched.
* **Impact on evidence:** one lane run died with `FATAL fetch failed` before writing anything. That log
  was overwritten when the same log path was reused for the successful re-run, so the file on disk now
  starts at `RUN P720A-20261028T040236Z` (07:32:36); the failed attempt left no artefact, and everything
  in this report comes from runs **after** the API was restored.
* **Repair:** `node .tmp-720a-pm2.cjs restart ariya-api` — the supervisor that already owns the stack
  (`pm2` → `scripts/run-api-dev.cjs` → `nest start --watch`), no configuration change, no new process
  type. The API came back as pid **11048** (`Application is running on: http://localhost:13001`,
  `health=200`, `ready` probe answered) and served every subsequent read.
* **Lesson applied:** no process is killed by a bare pid again; a harness process is identified by its
  command line first. This is exactly the class of mistake the phase guardrails warn about, and it is
  recorded here rather than left to be discovered in a log.

## §12 Reproduction recipe

```powershell
Set-Location E:\Ariya-Dev
# 1. the reconciliation itself (read-only; opens the real screens, writes docs/evidence/phase-7.20a/)
node .tmp-720a-reconcile.cjs
node .tmp-720a-financial.cjs        # the register lane, with pageSize instead of limit
node .tmp-720a-badge.cjs            # DOM truth for the ticket status badge

# 2. metadata: annotate the 7.19 manifest, then regenerate the README from it
node .tmp-720a-annotate.cjs P720A-20261028T040236Z
node .tmp-719-render-readme.cjs

# 3. re-assert every claim without touching the browser — exits 0 only if all pass
node .tmp-720a-verify.cjs           # 12 passed, 0 failed
```

Harness files added by this phase (untracked, at the repository root, none part of the product):
`.tmp-720a-reconcile.cjs`, `.tmp-720a-financial.cjs`, `.tmp-720a-badge.cjs`, `.tmp-720a-annotate.cjs`,
`.tmp-720a-verify.cjs`, `.tmp-720a-pm2.cjs`, plus the run logs `.tmp-720a-run.log` / `.tmp-720a-fin.log`
and the pre-annotation manifest copy `.tmp-720a-manifest-pre-annotation.json.bak`.

## §13 What a reader should take away

* The Phase 7.19 package is **sound about what it stored** and **imprecise about two of its own
  artefacts**: a 422 that belonged to a harness query, and a messaging screenshot that documented a
  failed click. Both are now explained with evidence, and neither was a data-loss event.
* The one new **real defect** it turned up is duplicated comments on the demonstration ticket, caused by
  a harness guard reading a field the detail route does not return. The rows are listed by id and left
  untouched.
* The blog and financial records are genuinely reachable and visible, including anonymously for the
  public post.
* **Realtime is still not accepted for any module**, and this phase does not pretend otherwise: proving
  it needs a fresh event and an authorized recipient, which §10 item 1 and 3 describe precisely.
