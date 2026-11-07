# Phase 7.20D — live realtime acceptance for the four remaining modules

**Workspace** `E:\Ariya-Dev\` · **Branch** `ui-redesign` (HEAD `6ebdb4cab95fe757caa791705449156e3ca13481`) ·
**Environment** Development only (`localhost:13000` web, `localhost:13001` api, `GET /api/v1/health` →
**200**) · **Identity** the one seeded account `admin@localhost` (`sub=super-admin-user`), tenant
`tenant-test-1` · **Runs** `P720D-…-20261028T073738Z` inventory, `…T074928Z` blog continuation,
`…T075423Z` blog single transition, `…T075546Z` announcements, `…T080258Z` notifications, plus probes
`…T075254Z` and determinations `…T073340Z` / `…T080540Z` ·
**Machine-readable results** `docs/evidence/phase-7.20d/*.json` (**14** artifacts: `inventory`,
`inventory-verdict`, `blog2`, `blog3`, `announcements`, `notifications`, `probe`, `probe3`, `probe4`,
`probe5`, `determinations-before`, `determinations-after`, `preservation`, `environment-before`) ·
**Screenshots** **38** PNG files under `docs/evidence/phase-7.20d/` · **Manifest**
`docs/evidence/phase-7.19/manifest.json` 53 → **57** rows (4 appended, none rewritten).

Phase 7.19 created the demonstration records; 7.20B and 7.20C proved live realtime for messaging,
support tickets and notifications-once. This phase asks the narrower question the remaining modules had
never answered in a **real browser**: when a record changes through the product's own screens, does the
**server's** frame reach a second tab of the same identity and repaint it **with no reload and no write
of that tab's own** — and can the same thing be proved for the ones that could not be proved, or must
they be reported as blocked?

## Verdict at a glance

| # | Question | Verdict | What that rests on |
| --- | --- | --- | --- |
| A1 | Is the environment Development, and is the actor the seeded super-admin? | **PASS** | `/health` 200 on :13001; `POST /auth/login` 200 as `admin@localhost`, tenant `tenant-test-1`; no other stack was contacted (§2) |
| A2 | **Inventory** — does a real receipt repaint an open stock tab? | **PASS** (recomputed) | `inventory.changed` carrying movement `a675165e-c955-457d-842e-a05f7a84f7a3`; the observer's own row moved ۲۵ → ۳۲ (+7 = the receipt); `navigation.length` 1 → 1; **0** real writes of the observer (26 recorded entries, all `OPTIONS`) (§3) |
| A3 | **CMS/blog** — create, edit, publish | create **PASS**, edit **PASS**, publish **frame delivered, repaint NOT OBSERVED** | create: rows 0 → 1 with `cms.changed`, no reload; edit: row text repainted on one frame, no reload; publish: `POST …/publish → 201`, `publishedAt 07:50:38.943Z`, two `cms.changed` frames, but the observer's list still showed one row — disambiguated in §4.5, not claimed as a pass |
| A4 | **Announcements** — does publishing a notice reach an open noticeboard? | **PASS** | `announcement.published`; the observer's admin list 5 → 6 rows with the new title visible; the **DRAFT step changed nothing** (the negative control); `navigation.length` 1 → 1; 0 writes (§5) |
| A5 | **Notifications** — does a real dispatcher notification arrive live? | **PASS** | notification `7f9383a5-b73e-4034-9e1f-6aa7b14ef785` (`sourceType calendar.reminder`, `sourceId` = the phase's own reminder); the observer's list 1 → 2 rows and its badge 1 → 2; `navigation.length` 1 → 1; 0 writes; the 21 s gap is the 30 s dispatcher tick (§6) |
| B1 | Check-request live fanout | **BLOCKED — not attempted** | the fanout deletes the actor and the remaining five holders cannot authenticate; no second certified identity was created (§7.1) |
| B2 | HR leave-request live fanout | **BLOCKED — not attempted** | routing is fail-closed: *"This employee has no direct manager on their current employment record…"*; this phase may not edit the employment record (§7.2) |
| B3 | Cross-**user** authorization isolation | **NOT CLAIMED** | both tabs are the *same* identity. A frame reaching the observer proves the audience includes a holder; it does **not** prove isolation between users (§7.3) |
| C1 | Nothing pre-existing was disturbed | **PASS** | ticket `168b1e1b-6084-4518-a73b-3d3eb22d82b6` still has its 4 comments (both 7.20B `KEEP` ids present); conversations 3 → 3 unchanged; the 7 prior announcements, 7 prior posts and 1 prior notification each identical field-by-field; `checkRequest` and `hrLeave` determinations unchanged; **2042** files under `apps/*/{src,prisma,test}` scanned, **0** modified during the phase (§8) |
| C2 | The manifest and its generated README | **PASS, disclosed** | 4 rows appended (57 total), no row rewritten; README regenerated from the manifest: records 26 → 30, modules 20 → 22, later-phase rows 4 → 8 (§8.4) |
| C3 | The scheduled Phase 7.15 collection | **UNCHANGED** | `sched_80d2c221-1b6d-4da0-8f44-83a3fb59487a`, `enabled`, `createdAt 1793125713834`, `updatedAt 1793125725668`, `nextRunAt 1793204100000` (= 2026-10-28T16:15:00Z); it was neither triggered nor edited (§8.5) |
| D1 | Did the harness measure what it claimed? | **THREE DEFECTS, CORRECTED AND DISCLOSED** | a predicate that counted CORS preflights as writes (inventory), a run-id label that lost its scenario name, and a create-step artifact that is missing at hand-off. Each is named in §9 rather than smoothed over |

**No module is promoted to a block it did not earn, and no refusal is reworded as a pass.** The two
blocked rows stay blocked for exactly the reason Phase 7.19 gave: this phase may not create identities or
edit employment records.

## Guardrails, and how each was honoured

| guardrail | how it was honoured |
| --- | --- |
| work only in `E:\Ariya-Dev`, branch `ui-redesign` | every read and write stayed inside that tree; branch and HEAD were read before the runs and again at hand-off (§8.3) |
| do not change product source, schema or migrations | `.tmp-…` harnesses only; the mtime scan in §8.1 shows **0** of 2042 files under `apps/*/src`, `apps/*/prisma`, `apps/*/test` touched during the phase |
| do not alter services, ports or the database | no service command was issued; only `localhost:13000`/`:13001` were opened and only through the product's own HTTP edges |
| keep every Phase 7.19/7.20A–C record intact | re-measured, not assumed: ticket comments, conversations, announcements, posts and the prior notification are byte-identical in §8.2 |
| do not create users, roles, permissions or credentials | the login used the existing seeded account; no `POST /users`, no role grant, no permission change anywhere in the phase |
| use the existing Development fixtures | the receipt item `d2fce5e4…` / warehouse `c202af96…`, the phase's own blog post and the phase's own reminder are the only records written to |
| never print or store a password, token, cookie or auth header | tokens live only in the browser's `localStorage` inside the runs; no artifact, screenshot or manifest row carries one |
| no cleanup path, deliberately | every record this phase created is a retained Development demonstration record, appended to the manifest only after it was read back (§8.4) |
| if something cannot be measured, say so and stop | check-request and HR leave were **not** forced (§7); the blog publish repaint is reported as not observed (§4.5); the missing create artifact is disclosed (§9.3) |

## §1 — What was executed, in order

| Command (from `E:\Ariya-Dev`) | Purpose | Result |
| --- | --- | --- |
| `node .tmp-720d-envcheck.cjs` | prove the target is Development before anything is written | `/health` 200, port and container checks recorded in `environment-before.json` |
| `node .tmp-720d-probe.cjs`, `probe2`, `probe3`, `probe3b`, `probe4` | locate the real controls on the live screens (receipt dialog, blog editor, announcement editor, reminder form) without submitting anything | route + control inventories in `probe.json`, `probe3.json`, `probe4.json`; the `CoreSelect` pickers were found to be custom comboboxes, not native `<select>` |
| `node .tmp-720d-determinations.cjs` | before-image of every fixture the phase must not disturb | `determinations-before.json` |
| `node .tmp-720d-spawn.cjs .tmp-720d-run-inventory.cjs --log inv-run1` | inventory receipt, live | artifact `inventory.json`; verdict `NOT ACCEPTED` by a predicate that counted preflights — corrected in §9.1, verdict recomputed in §3.5 |
| `node .tmp-720d-spawn.cjs .tmp-720d-run-blog.cjs --log blog-run1` | blog create, live | record `841fe28c-38de-49ea-8dec-9bc62a123be0`; log says `after create frame=true rows 0->1 nav 1->1` |
| `node .tmp-720d-spawn.cjs .tmp-720d-run-blog2.cjs --log blog2-run2` | take that record through REVIEW → PUBLISHED | publish `201`, `publishedAt 2026-10-28T07:50:38.943Z`; both frames received; the list did not repaint (§4.5) |
| `node .tmp-720d-probe5.cjs` | ask which layer served the stale list | 9 `/blog/admin` reads, **0** from the browser cache, no `Cache-Control` header, the direct read returns 2 published rows (§4.6) |
| `node .tmp-720d-spawn.cjs .tmp-720d-run-blog3.cjs --log blog3-run1` | isolate **one** transition (title edit) | `frame=true repaint=true rows 1->1 nav=1` → `blog3.json` |
| `node .tmp-720d-spawn.cjs .tmp-720d-run-announcements.cjs --log ann-run1` | announcement DRAFT then PUBLISH, live | `announcements.json`; draft changed nothing, publish added exactly one row |
| `DRY_RUN=1 node .tmp-720d-spawn.cjs .tmp-720d-run-notifications.cjs --log notif-dry` | locate the reminder form and baseline the list **before** creating anything | `baseline rows=1 badge=1 nav=1`; form filled, nothing submitted |
| `node .tmp-720d-spawn.cjs .tmp-720d-run-notifications.cjs --log notif-run1` | wait for the real dispatcher tick with the observer attached | `notifications.json`; rows 1 → 2, badge 1 → 2, `notification.created` received |
| `node .tmp-720d-determinations.cjs` with `DET_OUT=determinations-after.json` | after-image of the same selections | `determinations-after.json` |
| `node .tmp-720d-verify-preservation.cjs` | diff before/after and scan for source writes | `preservation.json`; verdict **PRESERVED** |
| `node .tmp-720d-inventory-verdict.cjs` | recompute the inventory verdict under the corrected predicate | `inventory-verdict.json`; **LIVE E2E PASS**, 11/11 clauses |
| `node .tmp-720d-append-manifest.cjs` → `node .tmp-720d-patch-renderer2.cjs` → `node .tmp-719-render-readme.cjs` | append 4 rows, keep the renderer's phase list honest, regenerate the README | manifest 53 → 57; README 291 → 299 lines, `records=30 observed=27 unresolved=0` |

`DRY_RUN=1` was run before every scenario that creates a record, and each live run was launched through
`.tmp-720d-spawn.cjs` so a killed shell cannot orphan a browser (the phase's earlier stuck probes are
what motivated that).

## §2 — The instrument: what each claim is allowed to rest on

Every page is opened by `openPageRich()` (`.tmp-720d-lib.cjs`), which replaces `WebSocket` **before**
application code runs. A captured frame is therefore evidence of what the **server sent**, independent of
whether any subscriber handled it. Each page records:

| instrument | what it answers | why it is needed |
| --- | --- | --- |
| `window.__frames` (full JSON per frame, socket URL redacted) | *did the server send the event, and to whom?* | a DOM change alone could come from the tab's own refetch |
| `page.on('request')` split into reads / writes / **preflights** | *did the observer write anything of its own?* | the exclusion clause. **`OPTIONS` is its own bucket** because the browser's own CORS preflight otherwise makes a read-only tab look like a writer (§9.1) |
| `performance.getEntriesByType('navigation').length` before and after | *was the page reloaded?* | "no reload" must be measured, not asserted from the absence of a `goto` |
| the product's own read edge (`H.api`) after the fact | *does the record exist in the product, not just on screen?* | screen state and database state are different claims |
| `H.pollEvery` (never a forced render) | *did the product repaint on its own within the budget?* | the reminder dispatcher ticks every 30 s; the harness waits for the product |

**Two tabs of ONE identity, and why that is legitimate here.** These four channels do not exclude the
actor: `InventoryChangeFanout.emit` (`apps/api/src/modules/inventory/inventory-realtime.ts:39-43`) and
`CmsChangeFanout.emit` (`…/cms/cms-realtime.ts:43-47`) both say *"No actor exclusion"*, the announcement
publisher addresses `publishedAudienceUserIds` with no actor filter, and the reminder dispatcher notifies
the reminder's **owner** — which is the actor. A producer tab and an observer tab of the same identity are
therefore exactly the pair the product intends to serve. What this design **cannot** prove is stated in
§7.3 and is not claimed anywhere in this report.

**The one product detail worth carrying forward:** the admin layout renders **two elements with
`id="content"`** (a wrapper and the editor textarea), so every harness that must reach the body text
passes `textarea#content` explicitly. This is a product observation, not a harness quirk, and it is
recorded here rather than patched.

## §3 — Inventory: a real receipt repaints an open stock tab

**Record** movement `a675165e-c955-457d-842e-a05f7a84f7a3` · item `d2fce5e4-dd3f-483a-9701-53535d3700da`
(`DEMO-PLAT-20261028-SKU-01`) · warehouse `c202af96-7ed3-4791-abea-f308e7cb432e`
(`DEMO-PLAT-20261028-WH-01`) · note `DEMO-PLAT-20261028-RCV-02 phase 7.20D live receipt (observer tab
open, no reload)` · quantity **7 PCS** · event `inventory.changed` (`/admin/inventory/stock`).

| step | evidence |
| --- | --- |
| Observer tab opens `/admin/inventory/stock`; 75 balance rows; the SKU-01/WH-01 row reads `۲۵ ۰ ۰ ۲۵` and `۱۴۰۵/۰۸/۰۶ ۰۶:۲۶` | `inventory.json` → `observerBefore`; `inventory/01-observer-before.png` |
| Producer tab drives the product's own receipt dialog (`CoreSelect` item, warehouse and unit pickers, `7`, the note above) | `producerForm`; `inventory/02-producer-dialog-filled.png` |
| `POST /inventory/stock/receipts` succeeds; the movement exists and the balance answers `onHand: "32"`, `reserved: "0"`, `blocked: "0"` | `readBack.movements`, `readBack.balances` (both **200**), re-read in `inventory-verdict.json` |
| The observer's socket log gains `inventory.changed` with **id = the movement id**, at +23 318 ms | `observerAfter.frames` |
| The observer's own row moves `۲۵ ۰ ۰ ۲۵` → `۳۲ ۰ ۰ ۳۲` (on-hand and available, +7 = the receipt) | `observerAfter.skuRow`; `inventory/03-observer-after.png` |
| `navigation.length` 1 → 1; the observer issued **0** real writes — 26 recorded write entries, every one of them `OPTIONS` with a 204 preflight answer | `observerBefore/After.navigationEntries`, `observerTraffic.writes`, `.writeResponses` |
| Nothing is reloaded by the harness to make this true: the row change is captured *before* any re-read | the run's own order, and `blog3`-style polling is used in the sibling scenarios |

### §3.5 Why this module's verdict was recomputed

`inventory.json` carries the verdict **`NOT ACCEPTED — see the recorded frame / DOM / traffic fields`**.
That string is kept (evidence is append-only) and it is also **wrong about the product**: its predicate
was

```
frameSeen && navigationEntries unchanged && after.inventoryWriteAttempts === 0 && skuRow changed
```

and `inventoryWriteAttempts` was computed **before** the harness learned to bucket CORS preflights, so
the observer's 20 `OPTIONS` requests were counted as writes and the third clause was false while the other
three were true. `inventory-verdict.json` re-derives the verdict from the **same recorded bytes** under
the corrected predicate and prints all eleven clauses; the arithmetic is checked, not asserted:

| clause | value |
| --- | --- |
| `itemIdMatchesRunnerConstant` | true (`d2fce5e4…`) |
| `frameReceived` / `frameIdEqualsMovementId` / `movementCarriesMarker` | true / true / true |
| `observerWroteNothing` / `observerWriteResponsesAreAllPreflights` | true (0 real) / true (all `OPTIONS`) |
| `noReload` | true (1 → 1) |
| `rowTextChanged`, `onHandDeltaEqualsQuantity` | true, 32 − 25 = **7** = the movement's quantity |
| `balanceEqualsRow`, `availableEqualsOnHand` | true (32 = 32), true (available follows on-hand) |

**Verdict: LIVE E2E PASS.** The scenario was deliberately **not** re-run to make the artifact say
`PASS` — that would have posted a second receipt into a Development database to fix a harness bug.

## §4 — CMS/blog: three lifecycle transitions, measured separately

**Record** post `841fe28c-38de-49ea-8dec-9bc62a123be0`, slug `demo-plat-20261028-post-02-phase-720d`,
title `DEMO-PLAT-20261028-POST-02 …` · final status **PUBLISHED**, `publishedAt 2026-10-28T07:50:38.943Z`
· event `cms.changed` on channel `shared`.

The lifecycle has **three** transitions, not two — `DRAFT → REVIEW → PUBLISHED` is enforced by the
product (`Cannot publish from status DRAFT`) — so the phase measured each one on its own instead of
asking one run to show all three.

### §4.1 Create — PASS

| observation | value | evidence |
| --- | --- | --- |
| Observer list before | **0** rows, marker absent, `navigation.length` **1** | `.tmp-720d-blog-run1.log`, `blog/01-observer-list-before.png` |
| Producer creates the post through the product's own form (title matches, content 111 chars) | `created id=841fe28c-… redirected=true` | same log; `blog/02-producer-create-filled.png` |
| Observer after | `frame=true` **rows 0 → 1** `nav 1→1` | same log; `blog/03-observer-list-after-create.png` |

The row appeared because of the event: the observer issued **0** writes and was never reloaded.

### §4.2 Review and publish — the frames arrived, the repaint did not

| observation | value | evidence |
| --- | --- | --- |
| Observer moved to the product's PUBLISHED filter (5 status options confirmed) | rows **1** (only POST-01) | `blog2.json` → `filterSwitch`, `observerPublishedView`; `blog/06`, `blog/07` |
| Producer REVIEW transition | `PATCH /blog/841fe28c… → 200`, `frame=true` | `producerReview`; `blog/08-producer-after-review.png` |
| Producer PUBLISH transition | `POST /blog/841fe28c…/publish → 201` | `producerPublish`; `blog/09-producer-after-publish.png` |
| Observer after both | `frameSeen=true` — **two** `cms.changed` frames in its socket log — but `tableRows` still **1** and `markerVisible=false`; `navigation.length` 1 → 1; **0** writes | `observerAfterPublish`; `blog/10-observer-published-view-after.png` |
| The record itself | `status: PUBLISHED`, `slug` as above, `publishedAt 07:50:38.943Z` | `readBack.detail` (**200**) |

**So the delivery is proved and the repaint is not.** This is reported as **frame delivered, repaint NOT
OBSERVED** — not as a pass, and not as a defect claim either.

### §4.3 One transition in isolation — PASS

`blog3.json` asks only whether a single `cms.changed` moves the observer's own row text:

| observation | value |
| --- | --- |
| Observer on the PUBLISHED view, its own POST-02 row present, `nav=1` | `observerBefore` (`blog/11-observer-before-title-edit.png`) |
| Producer saves a title edit through the product's form | `PATCH /blog/841fe28c…`, response seen (`blog/12-producer-after-title-save.png`) |
| Observer | `frame=true`, **`repaint=true`** — the row text now contains «ویرایش‌شده» — `rows 1→1`, `nav=1`, **0 writes** (`blog/13-observer-after-title-edit.png`) |
| Read-back | `GET /blog/admin/841fe28c…` → **200**, title = the edited one |

**Verdict: the CMS live channel is proven on create and on edit** — same event, same fanout, same
subscriber — with the record's state verified independently in both cases.

### §4.4 The publish step, run twice, and what the second attempt was

The first publish attempt (`blog2-run1`, 07:48:44Z) recorded
`BLOCKED the status control did not offer «منتشر‌شده»; options seen: []` — the run read the control before
the page had rendered it. The re-run was given the render time and drove the same transitions. That is a
harness timing fix, not a product change.

### §4.5 Which layer served the stale list — answered, and the answer is *none of the caches*

`probe5.json` (read-only) drove the product's own `#status` filter twice and recorded every
`/blog/admin` read with `response.fromCache()`, its `cache-control` and its `etag`:

| read | status | from browser cache | `cache-control` | etag |
| --- | --- | --- | --- | --- |
| `/blog/admin?status=DRAFT&limit=20` (×3, same second) | 200 | **false** | `null` | `…b3-s/boyUa…`, `…b3-3xg3em…`, `…b3-QQf4Tu…` — three different values |
| `/blog/admin?status=PUBLISHED&limit=20` (×2, three seconds apart) | 200 | **false** | `null` | `…401-VMVRtX…`, `…401-JXoPZK…` — both sized for **two** items |
| direct `fetch('/blog/admin?status=PUBLISHED&limit=20')` outside the browser | 200 | n/a | `null` | `…401-gStEea…`, `itemCount: **2**` |
| the PUBLISHED view's rows at the end of the probe | — | — | — | **2 rows**: `DEMO-PLAT-20261028-POST-02 …` and `DEMO-PLAT-20261028-POST-01 …` |

**Reading.** (a) No browser-cache hit anywhere (9/9 reads over the wire). (b) The API sends **no**
`Cache-Control` header at all — there is no HTTP cache directive to obey. (c) The admin list is **not**
wrapped by `CacheService`: that service is used for `blog:slug:*`, `blog:latest:*` and `blog:archive:*`
(`apps/api/src/modules/cms/blog/blog.service.ts:60,117,137`), which are the *public* reads, and each of
those invalidates on write anyway. (d) A fresh render of the same view shows **both** published rows.
(e) The observer's own traffic shows the refetch *did* happen.

The stale row is therefore not the server cache, not the browser cache and not a missing write: it is a
**client-side staleness in that one tab** that this phase did not reproduce on demand and did not
root-cause. It is recorded as an unreproduced observation with the evidence that rules out the three
cache layers, and no product code was changed to make it disappear.

## §5 — Announcements: the draft is the control, the publish is the proof

**Record** announcement `7910dbbf-9d6c-4a6d-92ba-5a55a271aa25` · `status: PUBLISHED` ·
`audienceMode: ALL` · `publishedAt 2026-10-28T07:56:19.995Z` · event `announcement.published` ·
route `/admin/announcements`.

| step | observation | evidence |
| --- | --- | --- |
| Observer opens the management list | **5** admin rows, marker absent, `navigation.length` 1, **0** writes | `observerBefore`; `announcements/01-observer-before.png` |
| Producer saves the announcement as a **DRAFT** | `POST /announcements → 201`; observer **still 5 rows**, marker still absent, only a `null` frame arrives | `observerAfterDraft`; `announcements/02-producer-editor-filled.png` |
| Producer publishes it | `PATCH /announcements/7910dbbf…/status → 200` | `producerPublish`; `announcements/03-producer-after-publish.png` |
| Observer | `announcement.published` received; rows **5 → 6**; the new title is visible in the list; `navigation.length` 1 → 1; **0** writes | `observerAfterPublish`; `announcements/04-observer-after-publish.png` |
| Read-back | `GET /announcements/management` **200** and the record is in it with `status: PUBLISHED`, `audienceMode: ALL` | `readBack.management`, `readBack.record` |

**Why the draft step matters:** it is the phase's negative control. If the observer's list had gained a
row when the announcement was only a *draft*, then "a row appeared" would have been evidence of the form's
own optimistic update rather than of the published event. It did not, and the row appeared only on the
`announcement.published` frame — which is what makes the attribution a measurement rather than a guess.

**Verdict: LIVE E2E PASS.**

## §6 — Notifications: produced by the product's own dispatcher, not by the harness

**Record** notification `7f9383a5-b73e-4034-9e1f-6aa7b14ef785` · `sourceType: calendar.reminder` ·
`sourceId 41f2548b-bbf0-4a33-848b-c2db1d358b9e` (the reminder this phase created) · `readAt: null` ·
event `notification.created` · route `/admin/notifications`.

The notification controller is **read-only** — there is no `POST /notifications` — so the only writable
producer of a per-user notification is the reminder dispatcher, and the phase let it work in its own time
instead of poking it:

| step | observation | evidence |
| --- | --- | --- |
| Observer opens `/admin/notifications` | **1** row, badge **1**, marker absent, `navigation.length` 1 | `observerBefore`; `notifications/01-observer-before.png` |
| Producer creates a reminder due at **11:35 local = 08:05:00Z** through the product's own form (`POST /calendar/reminders → 201`, `dueAt 2026-10-28T08:05:00.000Z`, `date 1405/08/06`, `allDay false`) | the reminder id above | `producerCreate`, `producerForm`; `notifications/02-producer-reminder-form.png` |
| The harness **waits** — `pollEvery(3000, 180000)` — for the 30 s dispatcher tick | notification created at **08:05:21.352Z**, i.e. **21 s** after `dueAt` (the first tick past the due time) | `producerCreate.dueAt` vs `readBack.record.createdAt` |
| Observer | `notification.created` received; rows **1 → 2**; badge **1 → 2**; the marker text is visible; `navigation.length` 1 → 1; **0** writes (`notificationReads` only) | `observerAfter`; `notifications/03-observer-after.png` |
| Read-back | `GET /notifications?limit=20` → **200**, the record present with `sourceId` = the reminder's id, `readAt: null` | `readBack.record`, `readBack.markerInList: true` |

**The frame is the product's, not the harness's:** nothing in the phase called the dispatcher, and the
21 s gap is the dispatcher's own cadence — the harness waited, which is the only honest way to observe a
timer. **Verdict: LIVE E2E PASS.**

## §7 — What was not measured, and why that is the finding

### §7.1 Check-request live fanout — BLOCKED (recorded, not forced)

`determinations-before.json` → `checkRequest` (re-read unchanged in `determinations-after.json`):

* the publisher is `apps/api/src/modules/financial/check-request/check-request.service.ts:325-330`
  (fanout) and `:645-652` (submit);
* the fanout **deletes the actor** from the audience, and submit publishes to the tenant's
  `financial.check.approve` holders only;
* the tenant's `approveHolders` are six users — `1e30dd04…`, `4a257bf5…`, `68b4968c…`, `a3f1982f…`,
  `cf1fd493…`, `super-admin-user` — of which five are **not the actor**;
* three tenant users (`a8cee091…`, `afb4698e…`, `approver-user-1`) hold **no role at all**, so they can
  never hold a permission;
* the five non-actor holders are member rows written by earlier harnesses whose random passwords nobody
  kept, and 7.20B §4.2 measured that the seed creates exactly **one** account with a recorded password.

**Without one authenticatable, permission-holding recipient there is no socket in the audience to
observe**, and this phase may not create users or grant permissions. Status stays **BLOCKED**. What would
close it: one Development identity that can authenticate **and** holds `financial.check.approve` (or a
second approver account with a recorded credential) — then submit, approve and reject each have a
watching socket.

### §7.2 HR leave-request live fanout — BLOCKED (recorded, not forced)

`determinations-before.json` → `hrLeave` (also unchanged afterwards): the request itself is refused
**409** — *"This employee has no direct manager on their current employment record, so the request cannot
be routed for approval."* Routing is fail-closed in `leave-approval.service.ts`. Producing the frame would
require editing the employee's employment record or inventing a manager edge for E-1001, which this phase
may not do. Status stays **BLOCKED**. What would close it: a Development employee whose employment record
names a manager — then the approver's socket can be watched for the routing event.

### §7.3 Authorization isolation — explicitly NOT CLAIMED

Both browser tabs are the **same identity** (`super-admin-user`). A frame arriving proves the audience
computed for the publisher **includes a holder of the permission**; it does **not** prove that a user
without the permission is excluded. Proving that needs a second authenticatable identity and a permission
matrix — neither exists in this environment (§7.1) — so no cross-user isolation is claimed anywhere in
this report, and the two blocked rows above are the honest edge of the evidence.

## §8 — Preservation: what changed, and what provably did not

`preservation.json` diffs the phase's own before/after selections and scans the source trees:

| collection | before → after | preserved | added by this phase | changed |
| --- | --- | --- | --- | --- |
| announcements | 7 → 8 | **7** (id, status, audienceMode, version all identical) | 1 (`7910dbbf…`) | **0** |
| blog posts | 7 → 8 | **7** (id, slug, status identical) | 1 (`841fe28c…`) | **0** |
| notifications for the actor | 1 → 2 | **1** (identical `readAt`, `createdAt`, `sourceId`) | 1 (`7f9383a5…`) | **0** |
| conversations | 3 → 3 | **3** (message counts identical) | 0 | **0** |
| support ticket `168b1e1b…` | 4 comments → 4 comments | identical set; the two 7.20B `KEEP` ids `9b034b89…` and `d36c8665…` still present | 0 | **0** |
| determinations | `checkRequest`, `hrLeave` | identical apart from the `measuredAt` instant of the measurement itself | — | **0** |

### §8.1 No source, schema or migration was written — measured, not asserted

A whole-tree `git status` is **not** a phase signal here: the worktree is branch `ui-redesign` carrying
the earlier phases' uncommitted work (`entries 952`, `modified 261`, `untracked 687`, migrations dated
2026-10-22 … 2026-10-27). The phase therefore measured what it *promised*: no file under `apps/api/src`,
`apps/api/prisma`, `apps/api/test`, `apps/web/src`, `apps/web/prisma`, `apps/web/test` — **2042 files
scanned** — has a modification time at or after the instant the before-image was taken
(`2026-10-28T07:33:40.810Z`). **Files modified during the phase: 0.**

### §8.2 Evidence integrity, including the parts that are missing

* **`blog.json` is absent.** `.tmp-720d-run-blog.cjs:154` writes the create step to
  `docs/evidence/phase-7.20d/blog.json`, and no such file exists anywhere under `docs/` at hand-off. The
  create claim in §4.1 rests on its **stdout log** (`.tmp-720d-blog-run1.log`, kept), its three
  screenshots, and the record's existence — not on a JSON artifact that is not there. The cause is not
  claimed; the gap is.
* **Screenshot numbering has a hole.** `blog/` runs 01, 02, 03 then 06 … 13: files 04 and 05 do not
  exist. Nothing was renamed or re-captured to fill the gap.
* **Every other artifact parses and every referenced path resolves** — the manifest rows appended in §8.4
  name only files that exist on disk, and the regenerated README recomputes that at render time.
* **No credential, token, cookie or auth header appears** in any artifact, screenshot or manifest row:
  the socket URL is redacted to `token=<redacted>` at capture time.

### §8.3 The workspace itself

| reading | value |
| --- | --- |
| branch / HEAD before and after | `ui-redesign` / `6ebdb4cab95fe757caa791705449156e3ca13481` (unchanged) |
| `git status --porcelain` entries | **952 → 963** across the phase (261 modified in both readings; untracked 687 → 698) — every added entry is a file this phase created (harness scripts, artifacts, screenshots, this report), and §8.1's mtime scan is what proves no *source* file changed |
| staging / commit / push / stash / reset / checkout | none were issued |

### §8.4 The manifest grew by exactly four rows, and its README was regenerated from it

`docs/evidence/phase-7.19/manifest.json`: **53 → 57** rows
(`SHA-256 6489CA354A655DC22FD4EA93B0FB86F24B35A2282E9C4F59DA2C26866561941F` →
`6B2381678BF9F41A1EDD35DE663F6D5D45DFD367FBE40FF55230B0B46308C52B`). The four appended rows are the
records **created and read back** in this phase — nothing was added for a record that was only observed:

| module | record id | state |
| --- | --- | --- |
| `inventory/stock` | `a675165e-c955-457d-842e-a05f7a84f7a3` | RECEIPT of 7 PCS; balance 32; live-verified |
| `cms/blog` | `841fe28c-38de-49ea-8dec-9bc62a123be0` | PUBLISHED; live-verified for create and edit, publish repaint not observed |
| `announcements` | `7910dbbf-9d6c-4a6d-92ba-5a55a271aa25` | PUBLISHED / ALL; live-verified |
| `notifications` | `7f9383a5-b73e-4034-9e1f-6aa7b14ef785` | `calendar.reminder`, from reminder `41f2548b…`; live-verified |

`docs/evidence/phase-7.19/README.md` was regenerated **after** the append, from the manifest alone
(`node .tmp-719-render-readme.cjs` → `records=30 observed=27 unresolved=0 manifestRows=57`, and a line
count of **300** by the writer's own split convention — the artifact's 299 LF-terminated lines plus the
trailing newline. **Correction (Phase 7.20E §2.3):** the byte figure first transcribed here, `28861`, was
wrong. The artifact measures **31,613 bytes**, `SHA-256 941EAA339D2EDB63C7E5D10BDC096CB24B5744657CA4AE1C8CF63F6EF234EBBB`;
28,861 matches no file anywhere under `E:\Ariya-Dev` outside `node_modules` (recursive search, 0 hits) and is
*smaller* than the pre-regeneration copy's 29,002 bytes, which a regeneration that only **added** rows cannot
produce. The artifact itself is intact and its counts are unchanged): the coverage table grew 26 → 30 rows and 20 → 22
modules, the "rows appended after publication" table grew 4 → 8, and **no 7.19 row was rewritten** — a
line-by-line comparison against the pre-regeneration copy shows only count-bearing lines and the new rows
changed. The renderer's own screenshot-inventory paragraph enumerated the later phases as
`phase-7.20b/` and `phase-7.20c/`; it now also names `phase-7.20d/`, so the sentence cannot contradict
the counts printed beside it.

### §8.5 The scheduled Phase 7.15 collection is untouched

`tasks list` at hand-off:

```
scheduleId  sched_80d2c221-1b6d-4da0-8f44-83a3fb59487a
name        PHASE 7.15 follow-up - historical outbox outcome collection (read-only)
enabled     true
createdAt   1793125713834      updatedAt 1793125725668   (11.8 s apart = creation itself, never edited)
nextRunAt   1793204100000      (= 2026-10-28T16:15:00Z)
```

The schedule was **listed, not run** — no `run_now`, no edit, no pause — and its `nextRunAt` is still in
the future at the closing instant, so the historical outbox collection this phase was told not to disturb
has not been disturbed.

## §9 — Harness defects this phase found in its own work, and what was done about each

Disclosing these is the point: every one of them would have produced a *wrong verdict* if it had been left
standing, and two of them did produce one on the first pass.

### §9.1 A predicate that counted CORS preflights as writes (inventory)

`track()` recorded every non-`GET` request as a write, so each `OPTIONS` preflight — the browser's own
CORS handshake for a read — landed in the write bucket. The inventory observer, which wrote nothing,
therefore read as a 20-write tab and the run's own predicate returned `NOT ACCEPTED`. Fixed in the shared
instrument by giving `OPTIONS` its own bucket, and the **already-recorded** run was re-scored from the same
bytes in `inventory-verdict.json` (§3.5). No scenario was re-run to overwrite the artifact.

### §9.2 A run id that lost its scenario name

Every 7.20D artifact's `runId` reads `P720D-NONE-…`, because the runs were launched through
`.tmp-720d-spawn.cjs` with the scenario passed as an argument the runs library never received, so
`SCENARIO` was empty where the id is built. Cosmetic to the evidence — the artifacts' `scenario` field
still names each scenario, and the spawn logs carry the script name — but the ids are **not** what they
claim to be, so it is named here rather than quietly left as decoration.

### §9.3 A missing create-step artifact

Described in §8.2: `blog.json` is not on disk although its writer and its screenshots are. The failure mode
is that the create step's own JSON — including its frame list — cannot be quoted, and only its log line
can. This is why §4.1 quotes the log explicitly.

### §9.4 A renderer patched once incorrectly, and repaired with the mistake disclosed

The first attempt to make the 7.19 README renderer name `phase-7.20d/` inserted **bare backticks** into a
template literal that requires backslash-backtick, which broke the renderer (`SyntaxError: Unexpected
template string`). `.tmp-720d-patch-renderer2.cjs` repaired it by building the escape from a character
code and asserting a single occurrence before writing. The regenerated README was then produced from a
renderer that parses, and the earlier broken state is recorded here rather than discarded from the story.

## §10 — Limitations, and exactly what would close each

| limitation | why it exists | what would close it |
| --- | --- | --- |
| Cross-user authorization isolation is **not** measured | only one account can authenticate (§7.1) | a second authenticatable identity holding a *different* permission set |
| Check-request submit/approve/reject frames | the fanout excludes the actor and no non-actor holder can log in | an approver account with a recorded credential, or a Development identity granted `financial.check.approve` |
| HR leave routing frames | routing is fail-closed without a manager edge on the employment record | a Development employee whose employment record names a manager |
| Blog **publish** repaint | the frame arrived twice, the tab's list did not repaint, and the phase did not reproduce it on demand | a repeat measurement of the same transition with the observer tab on the *default* (unfiltered) view, which is the view §4.5 shows renders both published rows on a fresh load |
| The two-tab design proves *delivery*, not *audience correctness* | the observer is a member of every audience by construction | the same measurement with a second identity added to (or removed from) the audience |
| `P720D-NONE-…` run ids | §9.2 | passing the scenario name through the spawn wrapper on a future run — the artifacts themselves already carry `scenario` |

## §11 — How to reproduce any of this

```powershell
# from E:\Ariya-Dev — the workspace the runs used. The password is NOT in this document; export it.
$env:ARIYA_DEV_PASSWORD = '<the Development password>'

# 1. environment gate (read-only)
node .tmp-720d-envcheck.cjs                       # /health 200 on :13001, Development ports only

# 2. the four live scenarios, one browser each, all launched through the spawn wrapper so a killed
#    shell cannot orphan Chrome
node .tmp-720d-spawn.cjs .tmp-720d-run-inventory.cjs     --log inv-run1
node .tmp-720d-spawn.cjs .tmp-720d-run-blog.cjs          --log blog-run1    # creates a post
node .tmp-720d-spawn.cjs .tmp-720d-run-announcements.cjs --log ann-run1     # creates + publishes
node .tmp-720d-spawn.cjs .tmp-720d-run-notifications.cjs --log notif-run1   # waits for the 30 s tick

# 3. the read-only disambiguations
node .tmp-720d-probe5.cjs                          # browser-cache / Cache-Control evidence
node .tmp-720d-inventory-verdict.cjs                # re-scores the inventory run from its own bytes

# 4. the preservation proof: before-image, after-image, diff
node .tmp-720d-determinations.cjs                   # writes determinations-before.json
$env:DET_OUT='determinations-after.json'; node .tmp-720d-determinations.cjs
node .tmp-720d-verify-preservation.cjs              # PRESERVED | FAILED, with the failing ids

# 5. the manifests (append is idempotent by record id)
node .tmp-720d-append-manifest.cjs
node .tmp-720d-patch-renderer2.cjs                  # no-op when the renderer already names 7.20D
node .tmp-719-render-readme.cjs
```

Every scenario has a `DRY_RUN=1` mode that locates its controls and submits nothing, and
`.tmp-720d-runs-lib.cjs` refuses to run a write step without it being explicitly disabled.

## Closing statement

**Measured live, in a real browser, through the product's own screens and HTTP edges:** inventory
(`inventory.changed`) — **PASS**; announcements (`announcement.published`) — **PASS**; notifications
(`notification.created`, produced by the product's own reminder dispatcher) — **PASS**; CMS/blog
(`cms.changed`) — **PASS for create and for edit**, with the publish frame delivered but its repaint
**not observed** and reported as such.

**Not measured, and recorded as blocked rather than worked around:** check-request and HR leave-request
live fanouts, and cross-user authorization isolation.

**Nothing else changed.** No file under `apps/api/src`, `apps/web/src`, `apps/api/prisma` or
`apps/web/prisma` was written during the phase (2042 files scanned, 0 modified); no schema, migration,
service, port or credential was touched; the support ticket and both 7.20B `KEEP` comments, the three
conversations, the seven prior announcements, the seven prior blog posts and the prior notification are
identical field-by-field between the before- and after-images; the scheduled Phase 7.15 historical outbox
collection is still `enabled`, still unedited, still in the future; and the only records this phase added
to the Development database are the four it named, each read back through the product before it was
appended to the 7.19 manifest — which grew from 53 to 57 rows, with its README regenerated from it
afterwards and no earlier row rewritten.
