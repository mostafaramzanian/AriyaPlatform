# PHASE 7.20E — POST-ACCEPTANCE EVIDENCE REVIEW AND G-1 READINESS

**Status: REVIEW COMPLETE — NOTHING WAS CHANGED IN THE PLATFORM; THE 7.17B EXECUTION GATE STAYS CLOSED;
RECOMMENDATION: `HOLD` (§6).**

| item | value |
| --- | --- |
| workspace | `E:\Ariya-Dev`, branch `ui-redesign`, HEAD `6ebdb4cab95fe757caa791705449156e3ca13481` |
| review window | **measurements 2026-10-28 08:32Z → 08:40Z** = 12:02 → 12:10 local (host offset verified **UTC+03:30**); the two writes and their formatting were completed by **08:56Z** = 12:26 local |
| subject | the acceptance package of Phase 7.20D, the scheduled Phase 7.15 collection, and Phase 7.17B readiness |
| documents read | `PHASE-7.20D-REMAINING-LIVE-REALTIME-ACCEPTANCE.md`; `docs/evidence/phase-7.20d/**`; `docs/evidence/phase-7.19/{manifest.json,README.md}`; `PHASE-7.15-HISTORICAL-OUTBOX-OUTCOMES.md`; `PHASE-7.15A-…` (status line); `PHASE-7.17-…`; `PHASE-7.17A-…`; `PHASE-7.17B-PREP-EXECUTION-PLAN.md`; `PHASE-7.18A-…` |
| product source | **not touched** — the newest mtime anywhere under `apps/api/src` predates this phase by **4.5 h** (§1.3) |
| runtime | **not touched** — no `pm2` start/stop/restart/reload; `pm2 describe`/`jlist` and the OS listener table were **read** (§4.4) |
| data | **not touched** — **0** database statements, **0** broker calls, **0** browser sessions, **0** harness re-runs (§2.5) |
| schedule | `sched_80d2c221-1b6d-4da0-8f44-83a3fb59487a` **read only** — not triggered, cancelled, paused, resumed, edited or duplicated (§3.1) |
| git | no stage, commit, push, stash, reset or checkout. `git status`/`rev-parse` only; porcelain **963** = 261 ` M` + 4 ` D` + 698 `??` (§1.3) |
| out of scope, never contacted | `E:\ERP`, Production, `publish-work`, backups, `platform.audit.retained` (not read, not drained), any new user/credential/role/permission |
| writes by this phase | **one new file** (this report) and **one disclosed correction inside 7.20D §8.4** (§2.3). No evidence, temporary file, historical record or ticket comment was deleted |

## Guardrails, as executed

| guardrail | how it was honoured |
| --- | --- |
| work only in `E:\Ariya-Dev` on `ui-redesign` | every read and write is absolute-pathed inside this workspace; the shell's *default* working directory is a different, stale checkout and was neutralised before any measurement (§1.2) |
| preserve all tracked and untracked work | no `git` state-changing command; all **69** `.tmp-720d-*` scratch files (228,879 B) and the **21** `.tmp-719*` files remain in place (§2.4) |
| do not rerun side-effecting operations | the four disclosed 7.20D harness defects were reviewed by **reading their artifacts**, not by re-running the harness; the inventory verdict was **not** recomputed a second time (§2.2) |
| do not stop, start, restart or reconfigure anything | one `pm2 describe` (read-only, filtered) and one `Get-NetTCPConnection` sample. No `pm2` mutation, no `docker` mutation, no watcher control |
| do not mutate the schedule or confuse it with 7.15A | the schedule was read through the scheduler's own `get` operation; the 7.15A distinction is restated and honoured (§3.3) |
| do not activate producers or drain `platform.audit.retained` | no broker call of any kind; the retained queue was not read, listed, drained or deleted |
| no new users, credentials, roles or permissions | none created; no credential, token, cookie or connection string appears here |
| do not execute 7.17B, and do not treat a past decision as runtime permission | §4.5 restates the rule with the four separate gates; **no stop/edit/restart window was opened** |
| never print secrets | only `pm2` metadata, listener metadata, file hashes, sizes and mtimes were printed |

## §0 — What this review is, and what it is not

| this review is | this review is not |
| --- | --- |
| a reconciliation of the 7.20D acceptance package against the **bytes on disk**, with an integrity anchor per artifact (§1.3, §2.4) | a re-measurement of the platform. No frame was observed, no receipt was created, no tab was opened |
| a faithful carry-forward of every 7.20D classification — nothing promoted, nothing softened (§2.1) | a promotion of the blog **publish** repaint, of cross-user isolation, or of the two `BLOCKED` rows |
| an authoritative answer to "has the scheduled 7.15 collection reported?" — **`PENDING`** (§3) | a substitute for the 7.15 collection, and **not** an inference from 7.15A |
| a check of 7.17B's preconditions, baseline evidence, test-harness gaps and runtime-safety requirements, each against a current measurement (§4) | an authorisation. The gate record's A1–A5 signature covers **design**, not a runtime window (§4.5) |
| exactly one recommendation, with the criterion that would change it (§6) | a request for G-1. **This report does not request G-1** |

## §1 — Method, the one environment hazard this review had to neutralise, and the integrity anchor

### 1.1 Tools used, all read-only

`git -C E:\Ariya-Dev rev-parse/status --porcelain` · `Get-FileHash -Algorithm SHA256` · `Get-Item`
(sizes, mtimes) · `Get-ChildItem -Recurse` (inventories) · `Get-NetTCPConnection -State Listen` ·
`pm2 describe ariya-api` (filtered) · the scheduler's `get` operation for `sched_80d2c221-…` ·
`Select-String` over the reviewed reports. **No `psql`, no `docker exec`, no `rabbitmqctl`, no `curl`,
no browser, no jest, no `prisma`, no `pm2` mutation.**

### 1.2 Finding M-1 — the shell's default directory is **not** the reviewed repository

Disclosed because it is a silent evidence-integrity hazard, and it was hit while gathering this review's
own evidence (one `ReadAllLines('docs\…')` call failed against a path that exists in the reviewed tree).

| fact | measurement (08:33Z) |
| --- | --- |
| the shell's default working directory | `C:\Users\ramza\.cline\worktrees\1f416\Ariya-Dev` — **a second, stale checkout**, not `E:\Ariya-Dev` |
| what that copy contains | same commit `6ebdb4c…`, but `git status --porcelain` = **30** entries; `docs/evidence/phase-7.19/manifest.json` = **49 rows**, `SHA-256 5AEB42FF11A9590DA4B42984C3ADD084CFCACF6B9E20D900F34725A1D84490D1` (the reviewed manifest is **57 rows**, §1.3) |
| what it does **not** contain | `docs/reports/PHASE-7.20D-…md`, `docs/evidence/phase-7.20d/` (0 files), and **0** of the 69 `.tmp-720d-*` files |
| the hazard | a relative-path read or hash in this shell silently inspects the **other** checkout and yields a different manifest, different row counts and different evidence |
| the mitigation, applied to every measurement in this report | **absolute paths only**; the two trees were separated by identity checks (`rev-parse`, porcelain count, manifest row count) before any figure was recorded |

No figure in this report was taken from the worktree copy. The worktree itself was **not** modified.

### 1.3 Reviewed bytes — the anchor this review is bound to

| artifact | measurement |
| --- | --- |
| repository | `ui-redesign` @ `6ebdb4cab95fe757caa791705449156e3ca13481`; porcelain **963** = **261** ` M` + **4** ` D` (`PHASE_A_COMPLETION_REPORT.md`, `PHASE_A_FINAL_SUMMARY.txt`, `PHASE_A_FINAL_SUMMARY.zip`, `PHASE_A_REPORT.html` — pre-existing deletions) + **698** `??` |
| `docs/reports/PHASE-7.20D-…md` | **41,663 B**, 495 lines, mtime 11:54:08 local, `SHA-256 C98FB039BAF124B7099EE29639B69EF497986C9C29317F85A3642B9BADD55994` **as reviewed**; after this review's disclosed correction (§2.3): **42,259 B**, 500 lines, `SHA-256 328FC9E6C4E38DC21AF7D79D2C4A881FAAE87979FA980A3CC80819512DCC7F3D` |
| `docs/evidence/phase-7.19/manifest.json` | **84,072 B**, **57** rows, `SHA-256 6B2381678BF9F41A1EDD35DE663F6D5D45DFD367FBE40FF55230B0B46308C52B` — **identical to the after-value 7.20D §8.4 quoted** |
| `docs/evidence/phase-7.19/README.md` | **31,613 B**, 299 LF-terminated lines (writer's split count 300), `SHA-256 941EAA339D2EDB63C7E5D10BDC096CB24B5744657CA4AE1C8CF63F6EF234EBBB` |
| `docs/evidence/phase-7.20d/` | **52 files** = **14 JSON** + **38 PNG**; PNG total **10,286,119 B**, grouped `probe` 17, `blog` 11, `announcements` 4, `inventory` 3, `notifications` 3 |
| combined digests (sorted `name:sha256`, SHA-256 of the joined list) | JSON **`778C4ABF5703B7BE4977485166AB983280191681A0E89DF997B88B1F7A03F78B`** · PNG **`2329FC829699679CB1B6D8FDA65992A7045A0D8B046224ADE27453B87F518C64`** |
| scratch preserved | `.tmp-720d-*` **69 files / 228,879 B**; `.tmp-719*` **21 files** — all still on disk |
| newest write under product source | `apps/api/src` **2026-10-28 07:31:18 local = 04:01:18Z** (`generated/inventory-client/schema.prisma`, git-ignored); `apps/web/src` **2026-10-28 00:10:12 local** (`CoreNotificationBell.tsx`); `apps/api/prisma` **2026-10-27 21:17:30 local**; `apps/web/prisma` **does not exist**. Every one of them predates this review window by ≥ 4.5 h |

Per-artifact JSON anchor (§2.5's "the review read these exact bytes"):

| artifact | bytes | SHA-256 |
| --- | --- | --- |
| `announcements.json` | 4,936 | `3EB342A1FACC0F7EF074F727C9BA7F7F4EA8595AEF8616F52E71C4B5FD14F717` |
| `blog2.json` | 6,639 | `2F664682E3AEC19F30361AAB7F2895FCBDCB356122B878C82103CCF7DA79DA70` |
| `blog3.json` | 2,969 | `C669E44895D84A9A41B0307A8D667F6A321CF50E044A243DC822F1FCE927F51D` |
| `determinations-after.json` | 13,852 | `38674E233314CF9A0CCED34AB758E0C50F7E2E4359C119E2609B33AE86A8DBC8` |
| `determinations-before.json` | 13,331 | `CA5A2D81A4A60D653045D9F84423D5567BEFB6F12CA579AAE6891138C0381CA8` |
| `environment-before.json` | 4,293 | `F144E15FF2AB1C2720E001A04309A762BF95CFC444B5136903284A9DA9611834` |
| `inventory.json` | 17,473 | `124632BCD2E01BFAAE7BB2E065EC66D075EEC9C69ECD5F237ECF99D347984EB5` |
| `inventory-verdict.json` | 4,843 | `11F48C8123BB944EF44FCBE7EF9A6928567DE0767EB9A42E60BB1D3245E052A8` |
| `notifications.json` | 4,174 | `5C0BC79BB14A5DB86F8CA4D96ACF05357261507702B00B819A20344A3A929E4E` |
| `preservation.json` | 4,000 | `6AB4F5C37D708FCF6887448B5712A05EC491F1869FDEFB9EB6A04DE06FE209A1` |
| `probe.json` | 55,670 | `EE3673FE08FE59B263D2FA45D67B9D81A5461D14C83A99A35B71F3E6CE625335` |
| `probe3.json` | 3,002 | `E51D3EBAB0B6BF3A04B5806E26C89B7C70FB9172ABDF97548A12ABC0F519B2BC` |
| `probe4.json` | 8,888 | `0A735B260A512A2CFFD17C782AF6F1ADB2532C745E778785D562F4A72BFBA6ED` |
| `probe5.json` | 2,719 | `0644337E33AF8CC8752328A5DFDBF8821A997D08F9226568F9E4F9B2436A61BF` |

## §2 — Review of Phase 7.20D

### 2.1 The classifications are retained unchanged — every one of them

| module / scenario | verdict **retained** | what it rests on (7.20D) | how this review checked it without touching the world |
| --- | --- | --- | --- |
| Inventory — `inventory.changed` | **PASS** (recomputed from the same recorded bytes) | movement `a675165e-c955-457d-842e-a05f7a84f7a3`; observer row ۲۵ → ۳۲; `navigation.length` 1 → 1; **0** real writes (26 entries, all CORS `OPTIONS`) | `inventory.json` (17,473 B) + `inventory-verdict.json` (4,843 B) hashed; the verdict file cites the 11/11 clauses; **no recomputation was re-run** |
| Announcements — `announcement.published` | **PASS** | admin list 5 → 6 with the new title; the **DRAFT** step changed nothing (negative control); 0 writes | `announcements.json` (4,936 B) hashed; 4 PNGs present |
| Notifications — `notification.created` | **LIVE E2E PASS** | notification `7f9383a5-b73e-4034-9e1f-6aa7b14ef785` from the phase's own reminder; list 1 → 2 and badge 1 → 2; no navigation, no write; the 21 s gap is the 30 s dispatcher tick | `notifications.json` (4,174 B) hashed; 3 PNGs present |
| CMS/blog — **create** and **edit** | **PASS as recorded, with the missing artifact disclosed** | create `cms.changed` + rows 0 → 1; edit repainted on one frame; both without reload | `blog2.json` (6,639 B) + `blog3.json` (2,969 B) hashed; screenshots present; **`blog.json` absent** (§2.2 D-3) |
| CMS/blog — **publish** | **frame delivered, repaint NOT OBSERVED — not promoted** | `POST …/publish → 201`, `publishedAt 07:50:38.943Z`, two `cms.changed` frames, observer list still one row; §4.5 disambiguates | `probe5.json` (2,719 B) — 9/9 reads over the wire, no `Cache-Control`, admin list not wrapped by `CacheService` — hashed and read |
| Check-request live fanout | **BLOCKED — not attempted** | the fanout excludes the actor; no second authenticatable holder; no identity was created | `determinations-before.json` (13,331 B) / `-after.json` (13,852 B) hashed and diffed field by field: **`hrLeave` is byte-identical**, and `checkRequest` differs **only** in its `measuredAt` stamp (07:33:41.295Z → 08:05:41.540Z) — every determination field is identical |
| HR leave-request live fanout | **BLOCKED — not attempted** | routing is fail-closed: *"This employee has no direct manager on their current employment record…"*; the employment record may not be edited | same two determination files |
| Cross-**user** authorization isolation | **NOT CLAIMED** | both tabs are the same identity | nothing to check; the 7.20D §10 limitation is retained verbatim as a limitation |
| Nothing pre-existing was disturbed | **PASS** | ticket with 4 comments (both 7.20B `KEEP` ids), conversations 3 → 3, 7 prior announcements / 7 posts / 1 notification identical, **2,042** files scanned / **0** modified | `preservation.json` (4,000 B) hashed: verdict `PRESERVED`; 69 scratch files still present |
| Manifest + README | **PASS, disclosed** | 4 rows appended (57 total), no row rewritten; README regenerated: 26 → 30 records, 20 → 22 modules, 4 → 8 later-phase rows | §2.4 — independent re-derivation from the two files |
| Scheduled 7.15 collection | **UNCHANGED** | `enabled`, `nextRunAt 1793204100000`; neither triggered nor edited | §3.1 — re-read through the scheduler |

**No promotion, no softening, and no refusal reworded as a pass.** The two `BLOCKED` rows stay blocked, the
publish repaint stays unobserved, and the cross-user row stays unclaimed.

### 2.2 The four disclosed 7.20D harness defects, reviewed without re-running anything

| id | defect as 7.20D disclosed it | this review's check (read-only) | disposition |
| --- | --- | --- | --- |
| **D-1** | the inventory write-predicate counted CORS `OPTIONS` preflights as writes, so the first run read `NOT ACCEPTED`; the verdict was recomputed from the **same recorded bytes** to 11/11 `PASS` | both files exist and are hash-anchored (§1.3); the verdict artifact is a statement about the recorded 26 entries, **not** a second instrument | **accepted.** Recomputing again would be a *second* measurement of the same bytes — deliberately not done. The defect is a harness defect and is disclosed as one |
| **D-2** | run ids were stamped `P720D-NONE-…` because the scenario name was lost in the spawn wrapper; the artifacts themselves carry `scenario` | the artifacts carry their scenario fields; the run-id label is cosmetic | **accepted as cosmetic**, with the fix named (pass the scenario through the wrapper on a future run) |
| **D-3** | the blog **create** step's `blog.json` is missing although its writer (`.tmp-720d-run-blog.cjs:154`) and its screenshots exist | the missing path is verified absent; the alternative evidence named by 7.20D (`.tmp-720d-blog-run1.log`, the create screenshots) is present | **accepted and re-disclosed.** The create claim is *log + screenshot* based, and is labelled that way here as well |
| **D-4** | the README renderer was patched once incorrectly (bare backticks in a template literal → `SyntaxError`), then repaired by `.tmp-720d-patch-renderer2.cjs`, which asserts a single occurrence before writing | `.tmp-720d-patch-renderer.cjs` (1,515 B) and `.tmp-720d-patch-renderer2.cjs` (1,821 B) present; the regenerated README parses and its counts agree with the manifest (§2.4) | **accepted.** The broken-then-repaired story is the correct record; nothing was removed to tidy it |

### 2.3 One defect in 7.20D's **own text**, found here, corrected in place and disclosed

7.20D §8.4 quoted the renderer as printing `README.md written: 300 lines, 28861 bytes`.

| check | result |
| --- | --- |
| does a 28,861-byte file exist? | **no** — a recursive search under `E:\Ariya-Dev` (excluding `node_modules`) returns **0** hits |
| the artifact's actual size | **31,613 B**, `SHA-256 941EAA33…`, 299 LF-terminated lines (it ends with LF, so the writer's own split count is 300 — that half of the quoted line is consistent) |
| is 28,861 plausible as an intermediate state? | **no** — the pre-regeneration copy (`.tmp-720d-readme-before.md`, 29,002 B, mtime 09:39:32 local) is already *larger*, and the regeneration only **added** rows, so a smaller byte count cannot follow it |
| classification | a **transcription defect in report text only.** The artifact is intact: its content matches the counts quoted beside it (30 records / 22 modules / 8 appended rows / 57 manifest rows), and the manifest's own after-hash in §8.4 matches the file on disk exactly (§1.3) |
| correction applied | `PHASE-7.20D-…md` §8.4 now states the measured size and SHA-256, names `28861` as the wrong value, and points here. The report is now **42,259 B / 500 lines**, `SHA-256 328FC9E6…` (§1.3). **The verdict of row C2 is unaffected** — it was `PASS, disclosed` and stays that |

This is exactly the class of defect 7.20E exists to catch: *the artifact was right and the sentence about it
was wrong.* It is recorded rather than silently fixed, and it is **not** a product or evidence defect.

### 2.4 Cross-checks this review re-derived independently

| check | method | result |
| --- | --- | --- |
| the manifest really has 57 rows, really contains the four 7.20D rows, and rewrote none | parse `manifest.json`, filter `phase === '7.20D'` | 4 rows; statuses as recorded: inventory *"PERSISTED + LIVE-REALTIME VERIFIED (frame inventory.changed → observer row 25 → 32)"*; blog *"…LIVE-REALTIME VERIFIED FOR CREATE AND EDIT (cms.changed repainted the observer list, no reload)"*; announcements *"…(the published row appeared in the observer; the DRAFT did not)"*; notifications *"…(notification.created → observer row and badge 1 → 2, no reload)"*. **None of the four claims a publish repaint** |
| the README was regenerated without rewriting a 7.19 row | line-by-line `Compare-Object` against `.tmp-720d-readme-before.md` (291 lines) | **22** differing lines. The **15** additions are the 4 new coverage rows, the 4 new later-phase rows and 7 replacement count/prose lines; the **7** removals are the coverage heading, the "*contains **4** row(s)*" sentence, the `manifest.json 53 rows` line, the screenshot-inventory heading, two count bullets and the later-phase list. **No removed line is a table row** → no pre-existing record row changed |
| the README's counts agree with its own tables | count table data rows per section | coverage **31** = 30 records + header; appended **9** = 8 rows + header; both agree with the prose and with the manifest |
| the preservation verdict | read `preservation.json` | `PRESERVED — every pre-existing fixture is byte-identical and only the intended demonstration records were added`; `gitContext { branch ui-redesign, entries 963, modified 261, untracked 698 }` — and the **same** 963 entries are measured now (§1.3), so nothing moved between the two instants |
| the schedule row C3 | §3.1 | unchanged |

### 2.5 What this review deliberately did **not** re-derive

| not done | why |
| --- | --- |
| no database query (**0** `psql`) | §3 is answerable from the schedule and the report; a "check" would add no authority and would touch the nine's database |
| no broker call (**0** `rabbitmqctl`), `platform.audit.retained` not read | explicitly forbidden; the retained queue's contents are not needed for any statement here |
| no browser, no harness re-run, no re-recorded receipt / announcement / notification | re-running a producer is a **write** to the platform; 7.20D's evidence is what is under review |
| no inventory verdict recomputation | the recorded bytes were already scored once; a second recomputation would be a second instrument, not a stronger one (D-1) |
| the 38 PNGs are hash-anchored as bytes, not re-read as contents | whether a screenshot *shows* a repaint is 7.20D's recorded observation; a hash cannot re-decide it |

## §3 — The scheduled Phase 7.15 collection: **`PENDING`** (not yet due)

### 3.1 The scheduler's own answer, read through its `get` operation

| field | value (observed 08:32:21Z = 12:02:21 local) |
| --- | --- |
| schedule id | `sched_80d2c221-1b6d-4da0-8f44-83a3fb59487a` |
| name | `PHASE 7.15 follow-up - historical outbox outcome collection (read-only)` |
| `enabled` | **`true`** |
| `nextRunAt` | **`1793204100000` = 2026-10-28T16:15:00Z = 19:45:00 local (+03:30)** |
| distance at observation | **462.6 minutes ≈ 7 h 43 m in the future** |
| `createdAt` / `updatedAt` | `1793125713834` / `1793125725668` — **unchanged** since 7.20D (§8.5) and since 7.17A/7.17B read them |
| run mode / workspace / cap | `act`; `C:\Users\ramza\.cline\schedules`; `maxParallel 1`; tags `phase-7.15, audit-outbox, read-only, development` |
| completed run | **none** — no finished result exists to retrieve |
| **state this review records** | **`PENDING`** |

Nothing was done to it: **not triggered, not run now, not paused, not resumed, not edited, not rescheduled,
not cancelled, and not duplicated.** The one *manual* alternative the brief rules out was therefore also
ruled out here — the run will happen on its own schedule or not at all.

### 3.2 The second, independent instrument agrees

`docs/reports/PHASE-7.15-HISTORICAL-OUTBOX-OUTCOMES.md` (283 lines) still reads, at line 10:
*"**Status: PRE-FLIGHT VERIFIED — OUTCOMES PENDING BY SCHEDULE for all nine events (section 3).**"*, and its
§11 outcome table still carries **nine `PENDING BY SCHEDULE` rows** with the summary
*"**0 of 9 observed as recorded, 9 of 9 pending by schedule, 0 failures identified.**"* Two instruments —
the scheduler and the report it will write — agree that the collection has **not** reported.

### 3.3 The distinction the brief insists on, restated once more

| run | status | what it is |
| --- | --- | --- |
| **7.15** (scheduled one-time collection) | **PENDING — this is the open precondition** | the authoritative, single-pass, read-only *confirmation* that fills the §11 outcome table; due 16:15:00Z, **8 minutes** after the last of the nine fell due (16:07:00Z), i.e. ≈ **48 relay polling cycles** (10 s cadence) |
| **7.15A** (accelerated, already complete) | **COMPLETE — 9/9 `AUDIT PERSISTED`** | an owner-authorised *acceleration* of the nine rows' `next_at`, a different operation on a different date. It is why the nine already have durable trail rows, and **nothing here is inferred from it** |

`PENDING` is a statement about **the schedule and the record**, not about the patch: the actor-identity
defect is closed at the **path** level (7.14) and the nine are complete at the **data** level through 7.15A,
but the *scheduled* confirmation the owner's own order puts first (7.17A §17.2 step 1) is still owed.

### 3.4 What that run must produce, so that this `PENDING` can be closed

Per 7.15 §7/§8: for each of the nine, exactly **one** `AuditLog` row; `userId` `NULL` (or equal to the actor
if re-created); `actorIdSnapshot` **equal to the payload's `actorId`**; the outbox row **gone**; **no** parked
residue — each classified `SUCCESS` / `PENDING BY SCHEDULE` / `RETRYABLE FAILURE` / `UNEXPECTED FAILURE` from
the joint result, with the aggregate end state (`AuditLog` 1266 → 1275, snapshots 1 → 10, `userId IS NULL`
372 → 381, four outboxes at 0) checked as a whole rather than explained away. A row still present after its
due time is a **failure**, not a delay, and the run's own instruction is to capture the minimum evidence and
**stop** — never to retry, replay, reschedule or delete.

### 3.5 What this review refused to do while answering §3

It did **not** query the five databases to "check whether the nine look done", because (a) it would add no
authority to a schedule-driven record, (b) it would be a *second* measurement of a state the collection run
owns, and (c) the nine's data-level completeness is already recorded by 7.15A. It also did **not** extrapolate
a classification from 7.15A, and it did **not** treat "the schedule still exists" as an outcome.

## §4 — Phase 7.17B readiness

### 4.1 The preconditions, each re-checked at this instant

| # | precondition (source) | state **now** | how it was checked here |
| --- | --- | --- | --- |
| **R-1** | PHASE 7.15's outcome **recorded** (7.17 §10-1, 7.18A §8.5-1, 7.17B §6.2, 7.17A §17.2 step 1) | **OPEN — `PENDING`** | §3.1/§3.2: `nextRunAt` still 7 h 43 m in the future; §11 table still nine `PENDING BY SCHEDULE` |
| **R-2** | owner authorisation to (a) edit `apps/api/src`, (b) `pm2 stop ariya-api` **before the first write**, (c) restart deliberately after validation | **OPEN — by design.** This review cannot grant it, and does not | the gate record's A1–A5 signature is a **design** signature (§4.5); no file in the repository grants a window |
| **R-3** | the spec-harness capability **P-3**: a `FakeChannel` that can `publish` (resolve / reject / reject-via-`options.timeout`) and a channel *pair* instead of the single last-wins `channelOptions` | **OPEN — capability absent** | re-read from 7.17B §4.4/§6.3, which measured it: `mockCreateChannel` overwrites on every call (`:125-128`, last-wins); the publish-channel fake has no `publish` mock. Groups 12, 13 and 15 of the run sheet are unwritable without it |
| **R-4** | the three reconciliations **P-1** (a *second* existing expectation re-pointed), **P-2** (a silently blind fence at `:310-325`), **S-3** (`persistent: true` on the retained publish: "explicit word or a recorded divergence") | **OPEN — one clarifying word each** | re-read from 7.17B §6.4; each is a text decision, not code, so nothing here depends on them |
| **R-5** | an authorised end-to-end capability (**R3**): a live broker plus a producer able to publish a **platform** event | **OPEN — not authorised** | 7.17A §10 step 9 makes R3 mandatory for the end-to-end claim; the residual producer path (`notifications/notification.publisher.ts:102`) publishes without the `contract` field and is dropped as legacy, so it is **not** a substitute |
| **Q-1** | 7.18A §8.5-2: a phase **authorised to edit `apps/api/src`** must exist | **OPEN** — the same thing as R-2(a), recorded separately because 7.18A states it as its own prerequisite | 7.17 §10-2, 7.17B §6.1 |
| **Q-2** | 7.18A §8.5-3 / 7.17 §10-3: the three S1 regressions must be **green before** the change | **NOT RE-RUN, and cannot be re-run by this review** | 7.17A §17.4 ran them read-only on 2026-10-28 06:44Z: audit suites `5 passed / 130 tests`, relay suite `4 passed / 51 tests`, `tsc --noEmit` with **no diagnostics** — but the **process exit codes were not captured**. The formal capture belongs to the 7.17B window (7.17B §5 step 8) |
| **Q-3** | the window authorisation itself is **unsigned** (7.17B §6.1) | **OPEN** | A1–A5 cover design only; the stop-and-edit permission is the owner's step 2 |

**Labelling note:** `Q-1…Q-3` are the 7.18A §8.5 prerequisite list, re-labelled here so they cannot be confused
with 7.17B §6.4's `S-3`/`S-4`, which are *report/spec inconsistencies*, not prerequisites.

Nothing in this list moved since 7.17B wrote it 1 h 10 m earlier, and **nothing here changes any of them.**

### 4.2 The original baseline evidence, re-verified byte-exact by this review

| file | 7.17B §3.2 SHA-256 | measured **now** (working tree) | measured **now** (`%TEMP%\aria-717b-prep-baseline\*.baseline`) |
| --- | --- | --- | --- |
| `audit.contract.ts` | `A42DD91F…984297` | `A42DD91F…984297` · 33,643 B · mtime **2026-10-27 21:17:30** | `A42DD91F…984297` |
| `audit-ingest.consumer.ts` | `D0E57894…98111F` | `D0E57894…98111F` · 10,433 B · mtime **2026-10-14 09:26:25** | `D0E57894…98111F` |
| `audit-ingest.consumer.spec.ts` | `BC4E1AE4…99BFC3` | `BC4E1AE4…99BFC3` · 20,343 B · mtime **2026-10-14 09:26:25** | `BC4E1AE4…99BFC3` |

All **three** hashes match on **both** sides, i.e. the working tree is byte-identical to the archive the plan
created (`%TEMP%\aria-717b-prep-baseline`, 5 files: the three baselines plus
`aria-717b-prep-baseline-contract.diff` 9,106 B and `aria-717b-prep-baseline-inventory.txt` 3,656 B; archive
present, unmodified). The plan's three rules therefore still hold **as written**, and its own re-verification
rule (§3.5-3: *re-hash at window open; a mismatch means stop, re-baseline and report*) is **not** triggered
by anything this review measured. The recovery path stays a **copy**, not a git command, because
stage/commit/stash/checkout remain forbidden.

### 4.3 The test-harness gaps, as gaps (not as defects of the product)

| gap | what is missing | who owns it | what closes it |
| --- | --- | --- | --- |
| **P-3 / R-3** | two-channel observation **and** a publish that can fail to confirm — today `channelOptions` is last-wins and `FakeChannel` cannot `publish` | the 7.17B implementation phase (inside the same spec file) | a channel **pair** plus a `publish` stub that can resolve, reject or reject via `options.timeout`. **No broker, no schema, no new suite** — mechanical, and it must be planned rather than improvised |
| **P-1** | 7.17A §11 says "**one**" existing expectation changes, but the spec asserts the replaced behaviour in **two** places (`:293-308`) | the same phase | one acknowledgment that re-pointing **both** rows *is* the repair of the defect |
| **P-2** | `:310-325` asserts `ack` once / `nack` never and **keeps passing** while no longer describing the code — a silently blind fence | the same phase | re-point or re-comment it in the same pass; its green status is evidence of nothing |
| **S-3** | 7.17A §8 requires `persistent: true` on the retry publish, while §11's case 9 omits it for the **retained** publish | the owner or the phase | one explicit word, or a **recorded divergence**. Until then 7.17B implements case 9 *literally* and flags the gap instead of "improving" it silently |
| **S-4** | silence on two smaller points | the phase | defaults already stated: **no** new cases in `audit.contract.spec.ts`, and the **60 s** first retry step (relay parity, not an improvised constant) |

None of these five blocks the *design*; three of them (P-1, P-2, S-3) are words in a report, and two (P-3's
harness, S-4's defaults) are already planned. **They are, however, exactly what a window must not improvise.**

### 4.4 Runtime-safety requirements — and one measured corroboration added here

| requirement (source) | state / measurement at this instant |
| --- | --- |
| the API holds a **live** consumer on `platform.audit.ingest`, so an edit under `apps/api/src` is a **deployment** | cited from 7.17A §17.3 (06:44Z: durable, `arguments []`, `consumers = 1`, `ack_required true`, prefetch 10, 0 ready / 0 unacked). **This review did not re-query the broker** (forbidden), so the current queue state is **not** claimed here |
| the watcher lives *inside* the process tree, so `pm2`'s own `watch=false` proves nothing | `pm2 describe ariya-api`: `status online`, `restarts **31**`, `uptime 4h`, `script E:\Ariya-Dev\scripts\run-api-dev.cjs`, `exec cwd E:\Ariya-Dev`, `watch ✘`, `unstable restarts 0` (08:36Z) |
| the stop must be **proved**, not trusted (7.17B §5 step 4: three negative samples over ≥ 5 s) | **corroborated here.** `Get-NetTCPConnection -State Listen` (08:35Z): `:13000` node pid **25876** (unchanged since 06:21Z), `:13001` node pid **21424**, `:15433` com.docker.backend pid 17232. 7.17A §15.1 recorded `:13001` = pid **24028** at 06:21Z — i.e. **the child that owns the API port was replaced while `pm2`'s `restarts` counter stayed at 31**, consistent with the *already disclosed* unattributed child boot at **06:43:32Z** in 7.17A §17.4. No new anomaly is claimed; the consequence is that **the listener + pid sample is the authoritative stop proof and `pm2`'s flag is not** |
| every invocation of the wrapper also runs `prisma:generate` | cited from 7.17B §2.3 — a second reason the restart (step 10) is a separate, owner-gated action |
| the four gates stay separate (7.17B §7) | `G-1` the window (edit + stop + one deliberate restart) · `G-2` the live observation **R3** · `G-3` producer activation · `G-4` draining `platform.audit.retained` (**never** in 7.17B). **All four are closed.** Even a signed G-1 implies G-3's honest cost: after the restart, real traffic starts filling `platform.audit.retry` — inherent to the authorised restart, not extra activation |
| the window's own safety rules | step 5 (nothing rebuilding/relaying: no new `dist` file, no new `File change detected` line, outbox counts unchanged), step 6 (historical state identical to the **most recent authoritative record** — 7.15's aggregates once it has reported), step 9 (diff **against the baseline**, not `HEAD`), step 11 (no `get`/`drain`/`purge`, no replay, no migration) |
| the environment hazard of §1.2 | a window must also be measured from **absolute paths inside `E:\Ariya-Dev`**, because the shell's default directory is a different checkout on the same commit |

### 4.5 Architecture decisions are **not** permission to change runtime state

The register A1–A5 (7.17A §17.1) is signed, and 7.17B §6.1 says so explicitly. It decides *design*:
the historical-residue closure and S2's deferred justification (A1), the retry bound and backoff (A2a), the
reuse of the untouched bytes on a second channel with confirm-before-ACK (A2b), the durable
`platform.audit.retained` queue with no consumer (A3), the deferral of tiers 3b/3c (A4) and the absence of a
counter (A5). **None of the five authorises an API stop, an edit under `apps/api/src`, a restart, a queue
declaration, a producer activation or a drain.** Those live in G-1…G-4 and in the owner's own order
(7.17A §17.2), whose **step 1 is 7.15's recorded outcome** — and step 1 is still open (§3.1). This review
performed **no** stop, edit, restart, topology change, broker interaction or schedule action, and it states
that as a negative rather than as an implication.

## §5 — Unresolved risks and remaining gaps (bounded, each with the cheapest next action)

| # | risk / gap | evidence at this instant | what it blocks | cheapest next action |
| --- | --- | --- | --- | --- |
| 1 | **7.15's outcome is unrecorded** | §3.1 — `PENDING`, due in 7 h 43 m | R-1, the owner's step 1, and the historical-residue decision (A1) | **wait** for 16:15:00Z; read §11 of the 7.15 report afterwards. Nothing else |
| 2 | **The blog publish repaint is unobserved** | 7.20D §4.5/§10: two `cms.changed` frames, no repaint, 9/9 reads over the wire, no `Cache-Control`, admin list not wrapped by `CacheService` | a `LIVE ACCEPTED` line for cms/blog **publish** | one repeat measurement with the observer on the **default, unfiltered** view — a live task, not a code change |
| 3 | **Check-request and HR-leave fanouts are untested** | 7.20D §7.1/§7.2 — fanout excludes the actor; routing fails closed without a manager edge | any audience claim for those two modules | a second authenticatable Development identity and/or a manager edge on one employment record. Both are **writes** and need their own authorisation |
| 4 | **Cross-user isolation is unclaimed** | 7.20D §7.3 — one identity only | "audience correctness" as opposed to "delivery" | the same measurement with a second identity added to / removed from the audience |
| 5 | **No automated fence on the two core-plane publishers** | 7.18A §4.2 M5, §9-6: the bell/toast path has no test at all | regression safety on the notification/announcement path | two assertions; needs a phase allowed to edit `apps/api/src` (7.18A §10 step 2) |
| 6 | **An unattributed child boot and a `--watch` restart drop every socket** | 7.17A §17.4 (six `File change detected` 06:38:56Z–06:42:17Z; child boot 06:43:32Z; `pm2 restarts` unchanged), corroborated by §4.4's pid change | any claim that "the API is stopped" without proof | the three-sample stop proof the plan already mandates (7.17B §5 step 4) — inside a **closed** gate |
| 7 | **A publish that reaches nobody is invisible** (no counter, return value discarded at all 20 call sites); no heartbeat either direction; no reconnect jitter; per-user socket cap absent | 7.18A §9 rows 1, 2, 3, 9 | nothing today (single-instance); all four become real at a second replica | keep single-instance (7.18A §7); each fix needs its own phase |
| 8 | **Two stale/parallel trees exist on the same commit** | §1.2 — the shell's default directory is a different checkout (49-row manifest, no 7.20d evidence) | any future relative-path evidence operation | absolute paths, plus the identity checks of §1.2 |
| 9 | **`P720D-NONE-…` run ids and a missing `blog.json`** | 7.20D §9.2/§9.3 | tidy reproduction of two 7.20D runs | fix the spawn wrapper's scenario pass-through on a future run; treat `blog.json` as permanently absent and keep citing the log |

**Not a risk, stated because a reviewer will look for it:** the inventory `NOT ACCEPTED → PASS` recomputation
is *not* on this list. It was a **harness predicate defect** corrected from the same recorded bytes, with the
defect itself disclosed (7.20D §9.1) — which is the correct treatment, not an unexplained flip.

## §6 — Recommendation

> ## `HOLD`

**Exactly one recommendation is made, and it is `HOLD`.**

| why not the alternatives | reasoning |
| --- | --- |
| **not `REQUEST G-1`** | the entry criterion the brief fixes is explicit: request G-1 **only** once the real 7.15 result is recorded **and** the 7.17B preconditions are confirmed. The first is **`PENDING`** (§3.1: `nextRunAt` 7 h 43 m in the future; §11 table still nine `PENDING BY SCHEDULE`) and therefore unmet. R-2/R-3/R-4/R-5 and Q-1/Q-3 are also still open (§4.1), so **two** of the two halves of the criterion are unmet, not one. Requesting the window now would invert the owner's own order (7.17A §17.2) |
| **not `INVESTIGATE DISCREPANCY`** | the brief reserves this for a 7.15 result that is *missing, failed or inconsistent*. 7.15 has **not run**, so there is no result to compare; the schedule, the report and the scheduler's state agree with each other (§3.1/§3.2). The two discrepancies this review did find were handled by rule: (a) the 7.20D **text** defect in §8.4 — bounded, disclosed and corrected, with the artifact proven intact (§2.3); (b) the `:13001` pid change — reconciled with the already-disclosed 06:43:32Z child boot, requiring no further forensics (§4.4). Neither is an unexplained platform state, which is what `INVESTIGATE` would mean |

**What would flip this to `REQUEST G-1`** — all four, in this order, with the evidence written down:

1. the scheduled 7.15 collection has run and its outcome is recorded in `PHASE-7.15-HISTORICAL-OUTBOX-OUTCOMES.md`
   (status line no longer "OUTCOMES PENDING BY SCHEDULE", **nine classified rows**, aggregates checked), and any
   `RETRYABLE`/`UNEXPECTED` classification is resolved on its own terms — **not** explained away;
2. the owner states the window in writing: edit the three files, `pm2 stop ariya-api` **before the first write**,
   one deliberate restart after validation (R-2/S-3);
3. R-3's harness capability and R-4's three one-word reconciliations are answered in the plan
   (the harness fix lands **inside** the window, on the spec file, before the wiring assertions are touched);
4. R-5/G-2 and G-4 are explicitly **excluded** from that authorisation, and G-3's honest consequence — real
   traffic beginning to fill `platform.audit.retry` after the restart — is stated and accepted.

Until then, the 7.20D/7.17 package is *ready to execute* and must not be executed. **Phase 7.17B is not
started by this report, and no API stop/edit/restart window is requested or opened by it.**

## §7 — No-change confirmation

| checked | value |
| --- | --- |
| files written by this phase | **one new file** — `docs/reports/PHASE-7.20E-POST-ACCEPTANCE-GATE-REVIEW.md` — and **one disclosed in-place correction** inside `docs/reports/PHASE-7.20D-…md` §8.4 (§2.3). Nothing else, inside or outside the repository |
| formatting of both written files | **UTF-8 without BOM, CRLF, a single trailing newline**; trailing blank lines trimmed at 08:49Z and one non-ASCII fraction glyph normalised to ASCII at 08:55Z — cosmetic only, and **no measured figure changed** (7.20D after the §2.3 correction: 42,259 B / 500 lines, as quoted in §1.3) |
| `apps/api/src`, `apps/web/src` | **no write of any kind.** Newest mtimes measured at 04:01:18Z / 2026-10-27 20:40:12Z — both **hours before** this review and unchanged by it (§1.3) |
| `apps/api/prisma`, migrations, schema | untouched; `prisma:migrate:*` never invoked; no Prisma client generated |
| `.env*` | not read, not copied, not printed. No credential, token, cookie, connection string or auth header appears in this report |
| database | **0** statements — no `psql`, no `docker exec`, no `INSERT`/`UPDATE`/`DELETE`/DDL, and the nine were not touched in any way |
| broker / queues | **0** broker calls. `platform.audit.ingest`, `platform.audit.retry` and `platform.audit.retained` were **not** listed, read, declared, drained, purged or deleted; no message was published, replayed, acked or nacked |
| runtime | no `pm2` start/stop/restart/reload/reconfigure; no watcher control; no `docker` state change; no port opened or closed. Only `pm2 describe` (read) and the OS listener table (read) |
| schedule | `sched_80d2c221-…` **read only** — not triggered, run now, paused, resumed, edited, rescheduled, cancelled or duplicated; `createdAt`/`updatedAt`/`nextRunAt` unchanged |
| users / credentials / roles / permissions | none created, none modified |
| git | no stage, commit, push, stash, reset, checkout. `git status`/`rev-parse` only; **0** staged files; `HEAD` still `6ebdb4cab95fe757caa791705449156e3ca13481`; porcelain **963** = 261 ` M` + 4 ` D` + 698 `??` at the review instant, and **964** = 261 ` M` + 4 ` D` + **699** `??` once this report exists — the phase's own file is the *only* delta |
| evidence, temporary files, historical records, ticket comments | **nothing deleted.** 69 `.tmp-720d-*` files (228,879 B), 21 `.tmp-719*` files, all 52 files of `docs/evidence/phase-7.20d/`, the manifest and the README are in place, and the 035 ticket's comments were not touched |
| `E:\ERP`, Production, `publish-work`, backups | never contacted |
| the parallel checkout of §1.2 | observed (identity checks only); **not** modified |

### Attestation

I attest that this review was executed as **read-only** against `E:\Ariya-Dev` on branch `ui-redesign`, that
every figure above was measured with absolute paths during the window 2026-10-28 08:32Z → 08:40Z, that the
only two writes were the deliverable and the disclosed correction of §2.3, and that **no platform state,
runtime, database row, queue, schedule, user, credential or product file was changed**. Every 7.20D
classification is carried forward unaltered; the scheduled 7.15 collection is recorded as **`PENDING`**; and
the single recommendation of this report is **`HOLD`**.

## §8 — One-line summary

**Phase 7.20D's acceptance package survives review intact — every verdict retained, four disclosed harness
defects accepted without re-running anything, one transcription error in its own §8.4 found and corrected —
while the scheduled Phase 7.15 collection is still 7 h 43 m in the future (`PENDING`, and not to be confused
with the completed 7.15A), and with 7.17B's preconditions (R-1…R-5, Q-1/Q-3), its harness gap (P-3) and its
four gates all still closed, the answer is `HOLD`: no G-1 request, no API window, and no runtime state
changed.**
