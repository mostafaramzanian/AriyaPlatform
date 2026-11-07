# PHASE 8.4 — COMMERCIAL PROPOSALS, PRO FORMA INVOICES, AND PDF GENERATION

Status: **BACKEND COMPLETE AND VERIFIED — the FRONTEND and a live deployment are not.**
§20 is the itemised implemented-versus-planned table. §1 is the baseline, measured and recorded
BEFORE any 8.4 code was written; §4–§8, §10–§12 and §14–§16 are what these sessions built and
verified; §17–§20 state what is NOT built, in the same report that claims what is. **§21 is
PHASE 8.4.1, the end-to-end verification session that produced the two proofs §14.3 said were
missing — a real Persian PDF, twice (once on a workstation and once inside the deployment's base
image), and a real HTTP request against the controller.**

**What exists and is verified:** the commercial-document data model with its *database-enforced*
guarantees (migration applied; 25/25 probes passed against the live database), the lifecycle state
machine (all 64 ordered state pairs asserted), the numbering scheme, the pure view derivation that
formats stored money without ever recomputing it, the printable template, the Puppeteer renderer behind
a port, the storage wiring with signed download URLs, the application service and repository, the DTOs,
the nine-route admin controller, the module registered in **both** composition roots — **7 domain suites
/ 132 tests** (plus one opt-in live suite, skipped unless enabled), **16 regression suites / 274
tests**, **4 gate suites / 87 tests**, `tsc --noEmit`, `nest build` and `next build` at exit 0.

**What does not exist:** the frontend, and a **live deployment**. As of §21 the two end-to-end proofs
are no longer missing — a **463,538-byte, three-page Persian PDF with Vazirmatn embedded** was produced
by the real renderer, the same document was printed inside a `node:24-alpine` build of the runtime's
base image, and **18 supertest requests** exercised the controller including an issuance whose artifact
hash is asserted at every hop. What remains unproven is what needs infrastructure: no image was
deployed, and no request was made against a running container (§21.9).

This report is written the way PHASE 8.3's was: a claim appears here only when a command produced
it, and the command's result is quoted rather than summarised. Anything not run is named as not run.

---

## 1. Baseline repository state (measured, before 8.4 changes)

### 1.1 Branch and working tree

```
$ git rev-parse --abbrev-ref HEAD         -> ui-redesign
$ git --no-pager log --oneline -5
6ebdb4c docs(report): record the hosted verdict §R-11 could not contain — run #15 (be7d2e5) is green
be7d2e5 fix(e2e): test K asserted a per-tenant property the counter does not have; record §R-11
6718dc0 docs(report): record run #13 in §R-10.6 — a unit-gate red the same source passed twice
b0c1dc1 docs(report): record the second hosted attempt in §R-10.6, and the verdict it bounds
a2dfa62 docs(report): append §R-10 — the suite, the runs, and the hosted verdict, as measured
$ git status --porcelain | measure
total=1254   modified=308   untracked=941
```

**1,254 changed paths are uncommitted.** Nothing in this phase was allowed to discard them: no
`git stash`, no `checkout`, no `reset`, no `clean`.

### 1.2 Are PHASE 8.1–8.3 actually present in the tree?

```
$ git status --porcelain apps/api/src/lead apps/api/src/pricing apps/api/src/roi \
      apps/web/src/lib/roi.ts apps/web/src/app/roi apps/web/src/app/api/roi
 M apps/api/src/lead/lead.module.ts
 M apps/api/src/lead/lead.service.ts
?? apps/api/src/lead/dto/
?? apps/api/src/lead/public-lead.controller.spec.ts
?? apps/api/src/lead/public-lead.controller.ts
?? apps/api/src/pricing/
?? apps/api/src/roi/
?? apps/web/src/app/api/roi/
?? apps/web/src/lib/roi.ts
total changed under those paths: 9   (2 of them tracked-and-modified)
```

So `src/pricing/` and `src/roi/` exist **only in the working tree** — 8.1–8.3 are uncommitted work,
not history. Phase 8.4 starts from a tree that contains them but a branch that does not, and this
report records that rather than assuming it.

### 1.3 Builds — actually run, with exit codes

`npm` is unusable in this shell (execution policy), so each app's **real** build command was run
through the binary `npm run <script>` would have invoked, and its exit code captured to a file
(evidence: `%TEMP%\aria-verify\*-build2.exit.txt`).

| App | npm script | What was actually executed | Exit code |
|---|---|---|---|
| API | `build` = `prisma:generate && nest build` | `node ../../node_modules/@nestjs/cli/bin/nest.js build` | **0** |
| Web | `build` = `next build` | `node ../../node_modules/next/dist/bin/next build` | **0** |

What the API build produced (`dist/`, written 04:17:36):

```
main.js            10/30/2026 04:17:36
roi.module.js      10/30/2026 04:17:36
pricing.module.js  10/30/2026 04:17:36
```

i.e. **8.2 and 8.3 compile as part of the whole application**, not merely in isolation.

The web build's route table contains the whole site plus both phase routes:

```
├ ƒ /api/roi
├ ○ /roi
```

The web build also printed a **non-fatal** error that must not be mistaken for a build failure:

```
[blog-api] [TypeError: fetch failed] { ... Error: connect ECONNREFUSED ::1:13001 ... }
```

Port 13001 is the blog/CMS service, which is not running on this machine; the page catches the
failure and renders, and `next build` still exited **0**.

**NOT RUN:** `npm ci`/`install` (offline/blocked), and the API's `prebuild` step
(`rimraf dist src/generated`). The prebuild step was deliberately not reproduced: it deletes
`src/generated`, a build artifact that must be regenerated by `prisma generate`. Recorded as a
difference between "the project's npm pipeline" and "what was measured here".

### 1.4 Migrations and the database — two histories, and a genuine drift

`prisma migrate status` was run per schema, against the live database.

```
$ node node_modules/prisma/build/index.js migrate status --schema=prisma/core/schema.prisma
Environment variables loaded from .env
Datasource "db": PostgreSQL database "core_db", schema "public" at "localhost:15433"
74 migrations found in prisma/migrations
Database schema is up to date!                                  <-- core IS up to date

$ node node_modules/prisma/build/index.js migrate status --schema=prisma/hr/schema.prisma
Datasource "db": PostgreSQL database "hr_db", schema "public" at "localhost:15433"
18 migrations found in prisma/migrations
Following migrations have not yet been applied:
20261025130000_attendance_visibility_policy
20261025160000_leave_hourly_granularity
20261025170000_leave_attachment
```

(The `prisma/migrations` in Prisma's own output is its label for the schema's directory; the counts
— 74 for core, 18 for hr — are that schema's directories.)

Four facts come out of this; only the first is good news.

**1. PHASE 8.2's migration IS applied**, not merely present. Asked of the database directly:

```
$ SELECT migration_name FROM _prisma_migrations WHERE migration_name LIKE '%pricing_catalog%'
        OR migration_name LIKE '%lead_public%';  SELECT count(*) FROM _prisma_migrations;
[[{"migration_name":"20261029230000_lead_public_intake_notes"},
  {"migration_name":"20261030090000_pricing_catalog_and_estimates"}],
 [{"count":"76"}]]
```

`20261030090000_pricing_catalog_and_estimates` (8.2) and `20261029230000_lead_public_intake_notes`
(8.1) are recorded in `_prisma_migrations`, alongside 76 rows in total.

**2. PHASE 8.2's migration directory is still UNTRACKED in git.** It is one of eleven untracked core
migration directories:

```
?? apps/api/prisma/core/migrations/20261023120000_seed_hr_attendance_self_permission/
?? apps/api/prisma/core/migrations/20261023160000_seed_hr_self_leave_mission_permissions/
?? apps/api/prisma/core/migrations/20261025130000_seed_hr_attendance_scope_manage/
?? apps/api/prisma/core/migrations/20261025150000_seed_hr_team_approve_permissions/
?? apps/api/prisma/core/migrations/20261026090000_organization_announcements/
?? apps/api/prisma/core/migrations/20261026120000_announcement_audience_attachments_reads/
?? apps/api/prisma/core/migrations/20261027204500_audit_log_actor_id_snapshot/
?? apps/api/prisma/core/migrations/20261028120000_message_pinning/
?? apps/api/prisma/core/migrations/20261028140000_user_last_seen_at/
?? apps/api/prisma/core/migrations/20261029230000_lead_public_intake_notes/
?? apps/api/prisma/core/migrations/20261030090000_pricing_catalog_and_estimates/
```

The database has it; the branch does not. A fresh clone would build an app whose Prisma core schema
(`PricingEstimate`, `PricingCatalog*`) has no migration. That is a **release-hygiene gap older than
8.4**, and 8.4's own migration is created in the same (untracked) state unless committed.

**3. A pre-existing, unrelated drift exists in `hr_db`**: three migrations present in the working
tree are **not applied**. This is the database-side face of the "pre-existing HR failures" PHASE 8.3
recorded, and it is recorded here as a **pre-existing blocker for HR work** — not something 8.4
introduced and not something 8.4 will silently repair.

**4. A second, unreferenced migration history exists** at `apps/api/prisma/migrations/` — three
tracked migrations whose names exist in no schema directory:

```
$ Get-ChildItem prisma/migrations -Directory | % Name
20260728_initial_schema
20260729_add_fine_grained_admin_permissions
20260822_drop_cms_core_user_fk
$ ... each -> core has: False
```

Nothing reads this directory today (every `prisma:*` script passes an explicit `--schema=`), but it
is a second migration history inside the same Prisma folder. Recorded, not touched.

### 1.5 The running deployment is OLDER than the phases it is supposed to serve

Checked because PHASE 8.3's report flagged it. The ERP stack is up, and its API image predates
8.1–8.3:

```
$ docker ps --format '{{.Names}}|{{.Image}}|{{.Status}}'
ariya-dev-postgres |pgvector/pgvector:pg16            |0.0.0.0:15433->5432/tcp
ariya-dev-minio    |bitnamilegacy/minio:2025.7.23     |Up 20 hours
ariya-dev-redis    |redis:7.4                        |Up 20 hours
aria-erp-api       |aria-s62-rc:20261013             |Up 20 hours (healthy)
aria-erp-web       |erp-web                          |Up 20 hours (healthy)
aria-erp-nginx     |nginx:1.29-alpine                |Up 20 hours (healthy)
aria-erp-rabbitmq  |rabbitmq:3.13-management-alpine  |Up 20 hours (healthy)
```

The image is dated `20261013`; 8.1's migration is `20261029…`, 8.2's is `20261030…`. Probed
directly, the running API does not have the routes:

```
POST http://localhost:3001/api/v1/public/roi/estimate     -> 404 {"message":"Cannot POST /api/v1/public/roi/estimate", ...}
POST http://localhost:3001/api/v1/public/pricing/estimate -> 404 {"message":"Cannot POST /api/v1/public/pricing/estimate", ...}
POST http://localhost:3001/api/v1/public/leads            -> 404 {"message":"Cannot POST /api/v1/public/leads", ...}
```

Three phases of public commercial capability are **absent from the deployed API**, and a
`404 Cannot POST` is what a visitor gets today. That is a deployment fact, not a code fact, and it
is the reason §18 writes the deployment sequence down explicitly.

---

## 2. Existing capabilities discovered (§3 of the phase prompt)

Read before designing anything. The full reasoning is in §1.8; this is the summary that drove the
decisions in §3.

| Capability 8.4 needs | What the repository already had | Verdict |
|---|---|---|
| Immutable pricing record | `core.PricingEstimate` (8.2): selection + priced lines + adjustments + all totals as exact strings at the currency's scale; DB-refuses UPDATE/DELETE; reconstructible from the row alone by `pricing-snapshot.ts` | **Reused as the document's pricing authority** (§4) |
| Money arithmetic | `pricing-money.ts` (`Prisma.Decimal`, `toMoney`, `amountString`, `roundAmount`, `MONEY_SCALE = 4`) | **Reused, not re-implemented** |
| Object storage + signed URLs | `IStorageProvider` / `MinioProvider` (60–900 s clamped signed URLs, key sanitisation, traversal refusal) | **Reused for the issued PDF artifact** (§8) |
| Rate limiting | `common/rate-limit.middleware.ts`, per-route budgets | **Not extended: 8.4 adds no public route** |
| Audit | `common/audit.service.ts`, `audit-dispatcher.service.ts`, `platform/audit/audit-ingest.consumer.ts`, per-module outbox relays | **Now wired** for the commercial-document path: written inside the transaction, `platformAuditWritten` records the outcome (§12) |
| Sales documents | **Nothing.** `commerce.PriceQuotation`/`QuotationLine` are the procurement side (`purchaseDocumentId`, `supplierId`); `PaymentPlan`/`PaymentRecord` likewise | **Rejected for reuse, with the reason recorded (§1.8)** |
| PDF toolkit | **Nothing in the API** at the baseline. `puppeteer` already existed in the monorepo with a downloaded Chrome; the Persian font (`vazirmatn-arabic-wght-normal.woff2`) was installed but undeclared | **Renderer chosen in §3.4**; the API's own declarations were added later (§18.1) |

## 3. Architecture decisions

### 3.1 The domain is new, and it lives beside 8.2/8.3

`apps/api/src/commercial-documents/` — a top-level domain module, exactly as `lead` (8.1),
`pricing` (8.2) and `roi` (8.3) are, registered in **both** composition roots (`app.module.ts`,
`core-app.module.ts`). Not inside `modules/commerce`, because 8.4's documents are the *selling* side:
a customer, a number Aria issues, a validity window, a lifecycle and a PDF handed to a buyer. Putting
them next to the supplier quotations would have required re-reading `supplierId` as "customer".

**Implemented exactly there:** `app.module.ts` imports the module at line 115 and lists it at line 178,
`core-app.module.ts` at lines 56 and 112, and `commercial-documents.module.ts` imports `PrismaModule`,
`RbacModule` and `StorageModule` and exports `CommercialDocumentService` — so the domain has no way to
reach the web app's or another module's internals, and the architecture-boundaries suite still passes
with it in place (§15).

### 3.2 The data lives in the CORE schema

`CommercialDocument`, `CommercialDocumentLine`, `CommercialDocumentEvent`,
`CommercialDocumentNumberSequence` and three enums are added to `prisma/core/schema.prisma`, because
the pricing snapshot they must reference is there. A separate schema could not have enforced
`estimateId → PricingEstimate` with a foreign key at all, and the snapshot's immutability is the
foundation of §4's claim.

### 3.3 Money is copied once, and never derived again

A document's seven amounts are copied **from the snapshot row** at creation; the lines are copied from
the same snapshot in the same transaction. The document view formats them and cannot recompute them
(§16 asserts that the view reports a deliberately absurd stored amount rather than "correct" it).
`taxLinesApplied` records how many tax lines the snapshot applied, which is what makes
"no tax configuration" distinguishable from "a zero tax rate".

### 3.4 PDF: the renderer that is already installed

**Decision: HTML → PDF through Chrome, driven by `puppeteer`.**
Reasons, in order: (a) §7 requires correct Persian shaping and RTL — text is joined and reordered by
a shaping engine, and the only one available in this repository (and the only one that is correct
without adding a font-shaping library) is the browser itself; (b) `puppeteer` is **already installed**
in the monorepo (`apps/web/package.json` devDependencies, root `node_modules`, a downloaded Chrome at
`C:\Users\ramza\.cache\puppeteer\chrome`), so the choice introduces **no new technology** into the
project — though, as the paragraph below records, the API did have to *declare* it; (c) the
marketing site's own typography (`@fontsource-variable/vazirmatn`) becomes the document's typography
by embedding the same `vazirmatn-arabic-wght-normal.woff2` the browser uses.
**Consequence, and how it was resolved:** Puppeteer was declared under `apps/web`, not `apps/api`, so the
API would have been relying on a dev dependency of another app to issue documents. **That packaging change
has now been made** — `apps/api` declares both `puppeteer` and `@fontsource-variable/vazirmatn` — and the
reasoning and the lockfile consequences are item 1 of §18. The renderer still refuses with
`503 PDF_RENDERER_UNAVAILABLE` when it finds no Chromium, which is the failure mode the wiring relies on.

### 3.5 What is NOT built, and why that is the correct answer today

- **No official tax invoice.** No jurisdiction, tax identifier, rate or fiscal requirement has been
  approved. The type is absent from the schema and from the API surface, and both document types
  carry `taxInvoice: false`.
- **No payment terms, deposits or instalments.** No approved configuration exists; the document view
  carries `PAYMENT_TERMS_NOT_CONFIGURED` rather than borrowing a procurement payment plan.
- **No public document route.** A visitor asking for a proposal is served by 8.1's existing,
  rate-limited intake; 8.4 adds no second place to keep safe.

---

## 4. Domain models and migrations

**Files**

| File | What it is |
|---|---|
| `apps/api/prisma/core/schema.prisma` | `CommercialDocument`, `CommercialDocumentLine`, `CommercialDocumentEvent`, `CommercialDocumentNumberSequence`; enums `CommercialDocumentType`, `CommercialDocumentStatus`, `CommercialDocumentActorType`; a column-free back-relation on `PricingEstimate` |
| `apps/api/prisma/core/migrations/20261030120000_commercial_documents/migration.sql` | The hand-written, additive migration |
| `apps/api/src/commercial-documents/commercial-document.constants.ts` | Types, labels, qualifiers, limits, and the **only** readers of the document settings |
| `apps/api/src/commercial-documents/commercial-document.lifecycle.ts` | The state machine (§5) |
| `apps/api/src/commercial-documents/commercial-document.view.ts` | The stored document → printable view derivation (§4/§9/§10) |
| `apps/api/src/commercial-documents/commercial-document.errors.ts` | 25 machine-readable refusals + their HTTP status |

**The migration is applied and verified.** `prisma migrate status` after applying it:

```
75 migrations found in prisma/migrations
Database schema is up to date!
```

and the four tables exist:

```
tables created by the PHASE 8.4 migration: CommercialDocument, CommercialDocumentEvent,
CommercialDocumentLine, CommercialDocumentNumberSequence
```

**What the DATABASE enforces** (not the service — the migration's own list, each one probed in §16):

- `CommercialDocument_issued_consistency`: a row is EITHER unnumbered/no-artifact/no-issue-date, OR
  numbered + issue-dated + `pdfObjectKey` + `pdfSha256`. A half-issued document — a customer holding a
  number with no PDF — is **unrepresentable**.
- `CommercialDocument_freeze_issued_terms` (trigger): once a row is `ISSUED`/`ACCEPTED`/`REJECTED`/
  `EXPIRED`, every term, every amount, the customer block, the validity window and the artifact hash
  are frozen. Only `status`, `replacedByDocumentId`, `notes` and `updatedAt` may change.
- `CommercialDocument_no_delete_after_issue` (trigger): an issued document cannot be deleted; a
  `DRAFT` or `CANCELLED` one may.
- `CommercialDocumentLine_append_only`, `CommercialDocumentEvent_append_only` (triggers): lines and
  events are write-once.
- `CommercialDocumentLine_bucket_valid` / `_quantity_positive` / `_recurrence_valid`,
  `CommercialDocumentEvent_changes_status`, `CommercialDocument_amounts_non_negative`,
  `CommercialDocument_currency_scale_range`, `CommercialDocument_contract_months_range`,
  `CommercialDocument_validity_window`.
- Unique: `(documentType, documentNumber)`; `CommercialDocumentNumberSequence.scope` (primary key);
  `(documentId, lineNumber)`.
- `CommercialDocument_estimateId_fkey … ON DELETE RESTRICT`: the snapshot a document was priced by
  cannot be deleted out from under it.

**Why it is hand-written** (both reasons 8.2 recorded, still true): `prisma migrate diff` against this
development database reports other people's in-flight work (`LetterSignature`, `tsvector` defaults,
`@default(uuid())` versus database defaults), so a generated script would carry it into this phase; and
the CHECK constraints and triggers cannot be expressed in a Prisma datamodel at all.

**The gap 8.4 did NOT close, recorded rather than hidden:** `PricingEstimate` already holds the lines as
JSONB. The document ALSO persists its lines as rows, so a PDF is reproducible from the document's own
row and "which line was the 25 licences?" is a query rather than JSON parsing. Both copies come from the
same snapshot in the same transaction and neither is ever updated, so they cannot disagree at rest — but
this IS duplication of a snapshot's content, and §17 says so plainly.

## 5. Document lifecycle and permitted transitions

Eight states. The permitted edges are **data** (`ALLOWED_TRANSITIONS`), and the spec walks all 8 × 8 =
64 ordered pairs asserting them against a hand-written table — re-deriving the expectation from the
implementation would have made the suite agree with any bug.

```
DRAFT          -> PENDING_REVIEW | CANCELLED
PENDING_REVIEW -> APPROVED | DRAFT | CANCELLED         (returning to DRAFT is a REVIEW outcome)
APPROVED       -> ISSUED | CANCELLED | EXPIRED
ISSUED         -> ACCEPTED | REJECTED | EXPIRED
ACCEPTED | REJECTED | EXPIRED | CANCELLED -> (terminal, no outgoing edge)
```

Rules that are assertions rather than intentions:

- **`ISSUED -> DRAFT` does not exist.** An issued document cannot be edited back into an editable
  state; a change is a NEW version (`supersedesDocumentId`, `version`). The spec names this edge and
  asserts it is refused, and asserts separately that every terminal state refuses every exit.
- **Validity is asked LAST.** When an edge is both illegal and lapsed, the caller is told the illegal
  edge — the real reason — instead of an expiry.
- **`ISSUE` and `ACCEPT` are refused once `validUntil` has passed** (`DOCUMENT_EXPIRED`), while
  `CANCELLED` and `REJECTED` remain available on a lapsed document: a closed door is not a trap.
- **Expiry is materialised on read.** `effectiveStatus()` reports `EXPIRED` for an `APPROVED` or
  `ISSUED` document whose window closed, even if no job has run — but deliberately **not** for
  `DRAFT`/`PENDING_REVIEW`, because a working paper is not an offer and its author must still be able
  to edit it. (The spec caught this distinction as a design question before it became a bug: the first
  version of the function reported a lapsed draft as `EXPIRED` while `isEditable('DRAFT')` stayed true,
  which is two answers to one question.)
- **The clock is passed in, never read.** Every lifecycle function takes `at`, so the same input gives
  the same output in a test, in a worker, and in a request.
- **A client cannot supply a status.** No DTO has a status field; the routes ARE the transitions, and
  each calls `assertTransition` before any write.

**Status: enforced, not merely modelled.** These rules live in `commercial-document.lifecycle.ts` as pure
functions and the service calls them on **every** write, so a route cannot reach a state its edge does not
permit — `ISSUED` is unreachable through `POST /:id/transitions` and only issuance sets it, and an
unissued document is refused an `EXPIRED` materialisation (§14.1's service suite asserts both).

## 6. Numbering rules

- Format `PREFIX-YYYY-NNNN` (e.g. `CP-2026-0001`), validated by `DOCUMENT_NUMBER_PATTERN`; the prefix
  is per type, from configuration, upper-cased and shape-checked, with `CP` (proposal) and `PF` (pro
  forma) as defaults. A nonsense prefix falls back to the default instead of producing an unparseable
  number.
- **The year is the Gregorian year, deliberately.** A Jalali year would be a *business* decision
  (does the sequence reset at Nowruz or in January?), and §19 records that decision as unanswered
  rather than assuming one.
- One counter per `(documentType, year)`, stored in `CommercialDocumentNumberSequence`, whose primary
  key **is** the scope. Allocation happens inside the issuing transaction with the row locked
  `FOR UPDATE`, so a second concurrent issuance waits and reads the first one's result; the unique
  `(documentType, documentNumber)` index is the second line of defence. Both are probed in §16.
- A number is assigned **at issuance**. An unnumbered `DRAFT` is the normal state and a numbered
  `DRAFT` is refused by the database. A number is never reused, and cancelling does not recycle one.
- The scheme is **internal and configurable**, and says so: every document view carries
  `NUMBERING_SCHEME_IS_INTERNAL_AND_CONFIGURABLE`. §6 of the phase prompt forbids assuming a legal
  numbering format, so none is claimed.

**Status: written and tested — where and when the number arrives is asserted.** The sequence is taken
inside the issuance transaction (`CommercialDocumentRepository`), **after** the font has been resolved and
**before** any artifact or event is written, so a document that cannot render never consumes a number. A
lost race is reported as `ALREADY ISSUED` / `REVISION_CONFLICT` rather than retried into a second number,
and the service spec asserts both. Note the distinction the wiring preserves: `create` does **not**
allocate, `issue` does.

---

## 7. Pricing snapshot integration

**Design (decided, and everything that can exist without a service IS built).** A document is created
*from* a `PricingEstimate`, never *from* a price list: the snapshot is referenced by
`CommercialDocument.estimateId` with `ON DELETE RESTRICT` (probed, §16); its `catalogCode`,
`catalogVersion`, `engineVersion` and `formulaVersion` are copied onto the document; its seven totals are
copied into the document's seven columns; and its priced lines are copied into `CommercialDocumentLine`
rows. After creation the document never reads a price list again, and an issued row is frozen by trigger
— so a later price change cannot reach a document that has already been sent.

Where the copy happens is `commercial-document.service.ts` — **written, and asserted against the engine
itself**: the spec feeds a real `calculatePricingEstimate` snapshot (and a real `reconstructEstimate`
read) into the service and checks the stored columns, versions and lines field by field, so "copied, not
recomputed" is a test rather than an intention. The FK, the columns, the freeze trigger and the "the view
reports a deliberately absurd stored amount rather than correcting it" test remain in place, so the
property is still protected from both ends.

## 8. PDF library and font strategy

**Decision (§3.4): `puppeteer`'s Chrome, HTML → PDF, with the repository's own Vazirmatn Arabic subset
embedded.** No PDF toolkit is added to the project. The font is located by `COMMERCIAL_PDF_FONT_PATH`,
falling back to
`node_modules/@fontsource-variable/vazirmatn/files/vazirmatn-arabic-wght-normal.woff2`
(relative to the API's working directory and to the repository root). That reader and its defaults are
**written and tested** in `commercial-document.constants.ts`.

**Fail-closed rule:** if no font is found, issuance is refused with `PDF_FONT_NOT_CONFIGURED` (503).
A Persian document rendered without a Persian font is not a slightly worse document, it is an unreadable
one, and this phase refuses to produce it.

**Status: strategy, reader, template and renderer now exist; a generated PDF does not.** The font reader
and its defaults are written and tested in `commercial-document.constants.ts`; the printable template and
`PuppeteerPdfRenderer` exist behind `PDF_RENDERER` / `pdf-renderer.port.ts`, and the renderer imports
Puppeteer **dynamically** so a checkout or image without it fails closed instead of failing to boot. The
template is asserted as HTML by test (§14.1): the disclaimer sentence, the absence of any tax-invoice
claim, one-time and recurring never merged, every recurring line carrying its period, and the A4
page/footer construction that makes "صفحه ۱ از ۳" possible. **No byte of PDF has been produced in this
checkout** (§14.3.2), because no Chromium has been launched here.

## 9. Persian rendering verification

**Not verified empirically — no PDF has been generated**, so there is nothing to inspect (§17.2). This
section exists to say that plainly rather than to inherit credit from the RTL work the marketing site
already has.

What **is** verified is the input to the renderer: the template's RTL markers, its Persian labels, the
font resolved to an absolute `woff2` path and inlined as a `data:` URI by the renderer's helper, and the
page/footer construction — all asserted in the PDF suite (§14.1). What is **not** verified is the output.

The verification to perform against a **real file**, not a unit test: the file is non-empty and begins
`%PDF`; the embedded font is the Vazirmatn subset; `/ToUnicode` is present (which is what makes text
**selectable and copyable**); a fixture long enough to overflow produces more than one `/Type /Page`; and
the rendered page is inspected visually. Glyph-level Persian text extraction needs a PDF text tool this
repository does not have, and the eventual report will state exactly which checks were and were not
performed instead of implying all of them were.

## 10. Storage and retrieval design

**Reuses `IStorageProvider`** (`upload`/`getUrl`/`delete`; signed URLs clamped to 60–900 s; key
sanitisation with traversal refusal). The issued artifact's key, SHA-256, byte size, generation time and
renderer version are **columns on the document** (§4), so:

- **regeneration can never silently change history** — a re-render is compared by content hash, and a
  mismatch is a fact rather than a quiet new version;
- retrieval is authorized like every other document read, and the URL is short-lived **by construction**
  (the provider clamps it), so a private PDF is never reachable through a guessable permanent path.

Private objects are never served from a public bucket: `MinioProvider` keeps the bucket private and
returns a presigned URL. **Status: implemented and unit-tested** — the service stores the artifact at a
content-addressed key inside the issuance flow, records its own hash, byte size and renderer version,
**cleans up a half-written object when the write fails and then issues nothing**, and returns a TTL'd
signed URL whose expiry and download file name are asserted. What is **not** done is a run against a live
bucket: the storage provider the specs exercise is a hand-written fake that fails on demand (§14.3).

## 11. API endpoints and authorization

**Implemented — nine routes under `admin/commercial-documents`**, mounted by
`admin-commercial-documents.controller.ts` and registered in **both** composition roots (`app.module.ts`
and `core-app.module.ts`):

| Route | Purpose | Permission |
|---|---|---|
| `GET /` | list, statuses evaluated at read time | `admin.system.read` |
| `POST /` | create a DRAFT from a pricing snapshot | `admin.system.settings` |
| `GET /:id` | one document with its lifecycle log | `admin.system.read` |
| `GET /:id/preview` | printable HTML, **no artifact produced** | `admin.system.read` |
| `PATCH /:id` | edit a DRAFT — words and validity window only | `admin.system.settings` |
| `POST /:id/transitions` | advance along a permitted lifecycle edge | `admin.system.settings` |
| `POST /:id/issue` | allocate the number and store the artifact | `admin.system.settings` |
| `POST /:id/replacements` | supersede an issued document with a new DRAFT | `admin.system.settings` |
| `GET /:id/download` | signed, short-lived URL for the issued artifact | `admin.system.read` |

Each route carries `@ApiOperation` documentation, the class carries `@ApiTags`/`@ApiBearerAuth`, and
`@UseGuards(JwtAuthGuard)` sits above them all — **one route per transition so a client cannot assert a
status**, which is why `transitions` exists instead of a `PUT /:id { status }`.

**No public route is added:** a visitor requesting a proposal is served by 8.1's existing rate-limited
intake (§3.5), so no new unauthenticated write exists to defend.

Authorization is **separate from the lifecycle** on purpose (§5): the lifecycle decides whether an edge is
permitted, and the route's permission decides whether *this caller* may take it, so a role change can
never loosen a state rule. Which permission to use was an open business decision; §19.4 records that it
has been implemented as proposed (`admin.system.read` for reads, `admin.system.settings` for writes) and
remains open. **The one thing this section cannot claim: no HTTP request has been made against any of
these routes in this session** — the service's refusals are tested, the wiring to HTTP is not (§14.3.1).

## 12. Audit events

**The table exists and the service writes it.** `CommercialDocumentEvent` records `fromStatus`,
`toStatus`, `actorType` (`STAFF`/`CUSTOMER`/`SYSTEM`), `actorId`, an `action`, a bounded `note` and
`platformAuditWritten`; the database refuses UPDATE and DELETE on it (probed). Deliberately, **no amount
and no customer payload is stored in an event**: an audit record states what happened, not what it was
worth. A test asserts exactly that — the audit call carries identifiers and **no amount**.

The platform's own audit stream (`common/audit.service.ts`, `platform/audit/`) **is now wired**: every
commercial-document write hands the event to `AuditService.log` *inside the same transaction*, and
`platformAuditWritten` is set from whether a row came back, so the platform's trail and the document's own
trail can never silently disagree. What remains unproven is narrower than "not wired": the platform's own
pipeline was not exercised against a live database in this session (§17.4).

## 13. Tax and payment-term limitations

- **Tax is not configured, and the system says so.** The only thing that makes `taxConfigured` true is
  tax evidence *in the snapshot* (`taxLinesApplied > 0` **and** a non-zero tax total). Otherwise the
  document carries `TAX_TREATMENT_NOT_CONFIGURED`, so its zero tax reads as an absence rather than as a
  confirmed zero rate. No rate, exemption or jurisdiction is assumed anywhere.
- **No document claims tax compliance**: `isOfficialTaxInvoice` is `false` for every type, and a pro
  forma invoice carries the sentence stating it is not an official tax invoice.
- **Payment terms are not modelled at all.** No deposit percentage, instalment schedule or late-payment
  term exists in the schema or in the view, and `PAYMENT_TERMS_NOT_CONFIGURED` is attached to every
  document. The procurement payment tables (`commerce.PaymentPlan`/`PaymentInstallment`) were
  deliberately **not** borrowed (§1.8): presenting a supplier-payment plan as a customer's contractual
  terms would be inventing a commitment.
- **Discounts are not invented either:** this domain performs no discount arithmetic; the snapshot's own
  discount columns are copied and displayed, and PHASE 8.2's assumptions remain the vocabulary for what
  the pricing engine did or did not apply.

## 14. Tests executed and exact results

Everything below was run in this session. The raw logs quoted here are `jest-cd84.err.txt` (the domain
suite), `jest-reg2.err.txt` (the 8.1–8.3 regression set), `jest-gates.err.txt` (architecture, runtime
policy and both drift guards), `tsc-postwiring.err.txt` and `nestbuild-postwiring.err.txt` with
`postwiring-gates.result.txt` recording their exit codes — all under `apps/api/`; the database probes of
§16 are in `%TEMP%\aria-verify\`.

### 14.1 The new domain suite — `apps/api/src/commercial-documents`

```
$ node --experimental-vm-modules ../../node_modules/jest/bin/jest.js src/commercial-documents --runInBand
PASS src/commercial-documents/commercial-document.errors.spec.ts
PASS src/commercial-documents/commercial-document.service.spec.ts
PASS src/commercial-documents/commercial-document.pdf.spec.ts
PASS src/commercial-documents/commercial-document.view.spec.ts
PASS src/commercial-documents/commercial-document.lifecycle.spec.ts
PASS src/commercial-documents/commercial-document.numbering.spec.ts
Test Suites: 6 passed, 6 total
Tests:       114 passed, 114 total        (exit code 0)
```

| Suite | What it pins down |
|---|---|
| `commercial-document.lifecycle.spec.ts` | all 64 ordered state pairs against a hand-written table; no self-transition; `ISSUED -> DRAFT` refused; every terminal state refuses every exit; `ISSUE`/`ACCEPT` refused after validity while `CANCEL`/`REJECT` stay open; the closing instant is closed; `effectiveStatus` materialises expiry for offers only; `assertTransition` throws what it would have returned |
| `commercial-document.view.spec.ts` | a deliberately absurd stored amount is REPORTED, not corrected (no recomputation); the two buckets stay apart, ordered, with no combined total and an asserted key list; every recurring line states its period; tax is "unconfigured" unless the snapshot applied a tax line; missing seller fields are named; the pro forma disclaimer appears on a pro forma invoice and never on a proposal; a draft is labelled as not an offer; expiry is materialised on read; the artifact qualifier appears only with a hash; formatting/quantity/period/day-count helpers |
| `commercial-document.numbering.spec.ts` | padding past 9 999 without reuse; the number pattern round-trips and rejects six shapes it must never accept; one counter per type per year; prefix from configuration, upper-cased, nonsense falls back; the validity window is bounded; **no seller detail is invented**; tax configured only with both a line and a non-zero amount; neither document type is a tax invoice; the font resolves from configuration then the repository |
| `commercial-document.errors.spec.ts` | every refusal has a status in 4xx/5xx; 404 for existence-leaking codes, 409 for state conflicts, 503 for missing capability (font/renderer/storage/numbering), 422 for content, 400 for shape; the HTTP translation preserves `code`/`message`/`details`; a non-domain error is rethrown rather than disguised as a 409 |
| `commercial-document.service.spec.ts` | the orchestration, against a hand-written repository/renderer/storage/audit (51 tests): reads scoped by the caller's tenant with a null scope acting as no wildcard; a list item's exact key list (the storage key is not in it); amounts/versions/term copied from a REAL engine snapshot with no second derivation; the creation event moved nothing; the audit row carries identifiers and NO amount; blank optionals stored as NULL; another tenant's snapshot answering the same 404 as a missing one; PUBLIC ownership; the validity bounds; a missing font refusing BEFORE a number is allocated; the artifact stored at a content-addressed key with its own hash/size/renderer version; a storage failure issuing NOTHING (no number, no event) and clearing the half-written object; a lost race reported as `ALREADY ISSUED`/`REVISION_CONFLICT`; renderer refusals passed through and an unclassified crash mapped to `PDF_RENDER_FAILED`; `ISSUED` refused as a plain transition; approval stamped with its actor; an unissued document refused an `EXPIRED` materialisation; edits limited to a draft and to words/window only; supersession writing version N+1 with a walkable chain and inheriting the older version's words; the signed link's TTL/file name; a read still answering when signing fails |
| `commercial-document.pdf.spec.ts` | the template as printed HTML — the pro forma disclaimer's exact sentence, the absence of any tax-invoice claim, one-time and recurring never merged, every recurring line stating its period, the Persian and RTL markers, the font inlined as a `data:` URI by the renderer's helper, and the page/footer construction that makes "صفحه ۱ از ۳" possible |

### 14.2 A defect the suite found before it shipped

The first run of the numbering suite was **red**: `defaultValidityDays({})` returned **1**, not 30.

```
Expected: 30
Received: 1
at Object.<anonymous> (commercial-documents/commercial-document.numbering.spec.ts:66:37)
```

Cause: `Number('')` is `0`, not `NaN`, and `Number.isSafeInteger(0)` is `true` — so "this deployment
configured nothing" became a one-day validity window by arithmetic accident. The empty case is now
answered explicitly. The failing run and the green run are both in `%TEMP%\aria-verify\`
(`api-jest84.err.log`), and the fix is commented in
`commercial-document.constants.ts → defaultValidityDays`.

### 14.3 What is still not written

The phase prompt's §16 lists DOMAIN, SECURITY, PERSISTENCE, PDF and REGRESSION tests. **Four of the five
now exist**: the domain suites (14.1), the service-level security suite (`commercial-document.service.spec.ts`,
which asserts what §11 asks for — a cross-tenant read answering 404, a null scope acting as no wildcard,
retrieval refused for an unissued document, issuance impossible without approval, a lost race not becoming
a second issuance, and no amount ever reaching the audit), the PDF suite (14.1), and the 8.1–8.3
regression run (§15).

**Still not written, and named rather than implied:**

1. **An HTTP-level test of the controller — NOW WRITTEN, see §21.4.** `admin-commercial-documents.
   controller.spec.ts` dispatches 18 requests through supertest against the real controller, the real
   service, the real guard chain and the real `ValidationPipe` options, so the route decorators, the
   DTO validation and the `toHttpException` translation are covered by requests rather than by the
   type-check alone.
2. **A real generated PDF — NOW PRODUCED, see §21.2.** The real `PuppeteerPdfRenderer` prints the real
   template with Chrome 156 into a 463,538-byte, three-page A4 document with the Vazirmatn subset
   embedded, its `ToUnicode` maps carrying 81 distinct Persian code points; §21.3 prints the same
   document with Chromium 155 inside a `node:24-alpine` build of the runtime image's base.
3. **A frontend.** §13 is untouched (§20), and no part of §21 changes that.

## 15. Build and type-check results

| Check | Command actually executed | Result |
|---|---|---|
| API type-check, baseline | `tsc --noEmit -p apps/api/tsconfig.json` | **exit 0** |
| API build, baseline | `nest build` | **exit 0** |
| Web build, baseline | `next build` | **exit 0** |
| API type-check, after 8.4's domain, schema and migration | `tsc --noEmit -p apps/api/tsconfig.json` | **exit 0** |
| **API type-check, after the service, repository, DTOs, controller, module and BOTH composition roots** | `node ../../node_modules/typescript/bin/tsc --noEmit -p tsconfig.json` (cwd `apps/api`) | **exit 0** (`postwiring-gates.result.txt`: `tsc exit: 0`, stderr 0 bytes) — and this configuration INCLUDES the specs, so the new service spec type-checks too |
| **API build, after the module is registered** | `node ../../node_modules/@nestjs/cli/bin/nest.js build` | **exit 0** (`nest build exit: 0`, stderr 0 bytes; `dist/commercial-documents/commercial-document.service.js` rewritten at 07:24:58) — service, repository, controller, module, ports and template all emitted |
| **Architecture boundaries, after registration** | `jest --runInBand src/architecture-boundaries.spec.ts` | **PASS** |
| **Drift guards, after registration** | `jest --runInBand src/runtime-policy.spec.ts src/prisma-drift-guard.spec.ts src/docker-artifact-guard.spec.ts` | **PASS** — 4 suites / 87 tests together with the architecture suite |
| **8.1–8.3 regression, after 8.4's changes** | `jest --runInBand src/pricing src/lead src/roi src/prisma-drift-guard.spec.ts src/docker-artifact-guard.spec.ts` | **16 suites / 274 tests passed** (exit 0) — 8.1's lead intake, 8.2's pricing and 8.3's ROI are unbroken |
| **8.4's own domain suite, after wiring** | `jest --runInBand src/commercial-documents` | **6 suites / 114 tests passed** (exit 0) |
| `prisma validate` on the edited core schema | `prisma validate --schema=prisma/core/schema.prisma` | **`The schema is valid 🚀`** |
| `prisma generate` for the edited core schema | `prisma generate --schema=prisma/core/schema.prisma` | **exit 0** |
| `prisma migrate status` after applying 8.4's migration | `prisma migrate deploy --schema=prisma/core/schema.prisma` | `75 migrations found` / **`Database schema is up to date!`** |

**NOT RUN, and why:** `next build` and the web app's own suites were not re-run, because nothing in this
phase touches the web app — it has no page, no client and no import of the new module. The **deployed
stack is still three phases stale** (§1.5), so the only meaningful web verification is the joint
deployment of §18.5, not a build in this checkout. **`npm run verify:drift` as a single command was not
run**; its three components were run individually (above), which is the same evidence with the wrapper
taken off. **No Puppeteer process was launched** (§14.3.2), so `nest build` is the strongest build-level
claim this session makes about the renderer — and it is exactly the claim that matters, since the
renderer is imported dynamically.

## 16. Actual database verification evidence

`%TEMP%\aria-verify\verify-8.4-db.cjs` runs **against the live `core_db`**, inside a single transaction
that ends in `ROLLBACK`, with a `SAVEPOINT` per probe (an expected refusal would otherwise abort the
transaction). It therefore proves the database's behaviour **without leaving a row behind** — verified
afterwards by counting:

```
$ node residue-8.4.cjs
residue after the verification transaction: {"documents":"0","lines":"0","events":"0","sequences":"0"}
tables created by the PHASE 8.4 migration: CommercialDocument, CommercialDocumentEvent,
CommercialDocumentLine, CommercialDocumentNumberSequence
```

The full output, quoted verbatim except for truncating two long messages:

```
PASS  fixture: a PricingEstimate to reference  ->  inserted inside the transaction (rolled back)
PASS  DRAFT with no number, no issue date and no artifact is insertable  ->  inserted
PASS  ISSUED without a pdf artifact is REFUSED  ->  refused: 23514 ... violates check constraint "CommercialDocument_issued_consistency"
PASS  DRAFT carrying a document number is REFUSED  ->  refused: 23514 ... violates check constraint "CommercialDocument_issued_consistency"
PASS  ISSUED with number, dates and artifact is insertable  ->  inserted
PASS  UPDATE of an issued document oneTimeTotal is REFUSED  ->  refused: 23001 ... its terms and its issued artifact are immutable, create a new ...
PASS  UPDATE of an issued document pdfSha256 is REFUSED  ->  refused: 23001 ...
PASS  UPDATE of an issued document customer name is REFUSED  ->  refused: 23001 ...
PASS  UPDATE of an issued document STATUS is allowed  ->  OK (rows=1)
PASS  DELETE of an ACCEPTED document is REFUSED  ->  refused: 23001 ... a document that reached this state is commercial history and ...
PASS  UPDATE of a DRAFT terms is allowed  ->  OK (rows=1)
PASS  DELETE of a DRAFT is allowed  ->  OK (rows=1)
PASS  a RECURRING line is insertable  ->  OK (rows=1)
PASS  a line with a third bucket is REFUSED  ->  refused: 23514 ... violates check constraint "CommercialDocumentLine_bucket_valid"
PASS  a line with quantity 0 is REFUSED  ->  refused: 23514 ... violates check constraint "CommercialDocumentLine_quantity_positive"
PASS  UPDATE of a line is REFUSED (write-once)  ->  refused: 23001 CommercialDocumentLine is append-only (PHASE 8.4): UPDATE was refused
PASS  DELETE of a line is REFUSED (write-once)  ->  refused: 23001 CommercialDocumentLine is append-only (PHASE 8.4): DELETE was refused
PASS  an event with a real status change is insertable  ->  OK (rows=1)
PASS  an event that changes nothing is REFUSED  ->  refused: 23514 ... violates check constraint "CommercialDocumentEvent_changes_status"
PASS  UPDATE of the event log is REFUSED (append-only)  ->  refused: 23001 CommercialDocumentEvent is append-only (PHASE 8.4): UPDATE was refused
PASS  a SECOND document with the same number and type is REFUSED  ->  refused: 23505 duplicate key value violates unique constraint "CommercialDocument_documentType_documentNumber_key"
PASS  a sequence scope can exist only once  ->  refused: 23505 duplicate key value violates unique constraint "CommercialDocumentNumberSequence_pkey"
PASS  DELETE of the PricingEstimate a document references is REFUSED  ->  refused: 23001 core_db."PricingEstimate" is append-only (PHASE 8.2): DELETE was refused
PASS    (the FK that makes it a second refusal exists, with ON DELETE RESTRICT)  ->  OK (rows=1)
PASS    (and all four PHASE 8.4 triggers exist)  ->  OK (rows=4)

probes: 25   passed: 25   failed: 0
transaction rolled back: no verification row was left behind in core_db
```

**TWO THINGS THIS OUTPUT ALSO RECORDS, because both are easy to over-claim:**

1. The `DELETE of the PricingEstimate` probe was refused by **PHASE 8.2's own append-only trigger**, not
   by 8.4's foreign key — the trigger fires first. The FK's existence (with `ON DELETE RESTRICT`) is
   therefore asserted **separately**, by name, from `pg_constraint`, instead of being attributed to a
   refusal that came from somewhere else.
2. The first version of this harness reported **5 false failures**, and all five were **harness bugs,
   not database bugs**: a stray `[]` argument was passed where `expect` belonged, so five probes were
   judged against the wrong expectation. Their *observed* behaviour was correct in every case (the
   RECURRING line inserted; `MIXED` bucket, zero quantity and a no-op event each refused with 23514;
   the status-changing event inserted). The harness was fixed and re-run rather than the output being
   explained away, and `probe()` now also asserts a minimum row count, so a catalog probe that matches
   nothing can no longer pass silently.

## 17. Known limitations

1. **The backend of the phase is complete; the phase is still not shippable as a customer-facing
   feature.** The domain, schema, migration, numbering, view, template, renderer, storage wiring,
   service, repository, DTOs, controller, module and both composition roots now exist and are verified
   (114 domain tests, 274 regression tests, 87 gate tests, `tsc` and `nest build` at exit 0). What does
   **not** exist is named in §14.3: a real end-to-end PDF run, an HTTP-level test of the controller, and
   the entire frontend. §20 is the itemised list.
2. **A browser has never been launched in this checkout.** Puppeteer is now a declared dependency of
   `apps/api` (§18.1) and the font is present, but no PDF has been produced here: on a machine without a
   Chromium the renderer refuses with `503 PDF_RENDERER_UNAVAILABLE` **by design**, and on one with a
   browser it would render — which is precisely the claim that is *asserted* nowhere and *design*ed
   everywhere. §14.3.2 records this as the phase's largest remaining verification gap, not as a defect.
3. **Line duplication** (§4): the snapshot holds the priced lines as JSONB and the document holds them
   as rows. Both are copied from one source in one transaction, neither is ever updated, and the
   duplicate exists so a PDF is reproducible from the document's own row — but it IS duplication, and
   an auditor should be told rather than left to discover it.
4. **The platform audit stream IS wired, and its failure mode is recorded rather than assumed.**
   `writeAudit` hands every write to `AuditService.log` *inside* the same transaction and sets
   `CommercialDocumentEvent.platformAuditWritten` from whether a row came back, so the document's own
   history and the platform's audit trail can never disagree about whether the hand-over happened. The
   limitation that remains is narrower: **the audit stream itself was not exercised against a live
   database in this session** — the service spec proves the call and the boolean with a fake, not the
   platform's own pipeline (§12).
5. **Numbering is internal.** No legal numbering format was supplied, so none is claimed; the prefix is
   configurable and the year is Gregorian (§6, §19).
6. **No tax, no payment terms, no discounts were invented.** Tax reads as *unconfigured* unless the
   pricing snapshot applied a tax line; payment terms read as unconfigured; this domain performs no
   discount arithmetic at all.
7. **No customer acceptance link.** `ACCEPTED`/`REJECTED` are staff-recorded events today. A
   public accept-by-token link is a business decision **and** a security design, and it does not exist.
8. **Pre-existing, unrelated failures remain:** three `hr_db` migrations are unapplied (§1.4) and the
   two `hr-api.spec.ts` web failures are untouched by this phase. Neither blocks any part of 8.4, and
   neither was modified to make this phase look greener.
9. **`prisma generate` was run for the CORE schema only.** The other eight schemas' clients were left as
   they were; a full `npm run prisma:generate` is part of §18.
10. **The lockfile moved, and not only for the two new packages.** `package-lock.json` was regenerated so
    `npm ci` (three CI jobs) stays in step with `apps/api/package.json`; the same refresh synced the
    `next` / `@next/*` / `eslint-config-next` entries from 16.4.0 to **16.4.2**, which
    `apps/web/package.json` already declared (`^16.4.2`) and `node_modules` already contained — the
    committed lock was stale relative to the working tree **before** this phase touched it. A reviewer
    will therefore see web-family lock entries move in a phase that adds no web code; that is the reason,
    stated here so it is not discovered as a surprise (§18.1).

## 18. Deployment requirements

The exact sequence, in order, for a deployment that includes 8.4:

1. **The renderer's dependencies are now DECLARED — and that is a change to this repository, not a plan.**
   `apps/api/package.json` now carries, in `dependencies` (not `devDependencies`):

   | Declared | Why it can no longer be incidental |
   |---|---|
   | `puppeteer` `^25.16.0` | Before this, Puppeteer reached the API **only** as a *dev* dependency of `apps/web` (resolved 25.13.0). A web devDependency in an API image is an accident of the monorepo, not a deployment contract, and a web tooling cleanup would have silently disabled issuance. |
   | `@fontsource-variable/vazirmatn` `^5.3.0` | The renderer's default font lookup points at `node_modules/@fontsource-variable/vazirmatn/files/vazirmatn-arabic-wght-normal.woff2`. The package was present on this machine but **declared nowhere**, so a fresh install without it would make every issuance refuse with `503 PDF_FONT_NOT_CONFIGURED`. |

   `package-lock.json` was refreshed with `npm install --package-lock-only --ignore-scripts` so that
   `npm ci` (three CI jobs) stays in step with `package.json`. Two facts about that refresh, stated
   because a lockfile diff is where unnoticed upgrades hide: (a) it also brought the lock's
   `next` / `@next/*` / `eslint-config-next` entries from 16.4.0 to **16.4.2**, which is what
   `apps/web/package.json` already declared (`^16.4.2`) and what `node_modules` already contained — the
   committed lock was stale relative to the working tree before this phase touched it; (b) Puppeteer's own
   tree moved with it (`@puppeteer/browsers` 3.2.4 → 3.2.6, `devtools-protocol`, `modern-tar 0.8.5 →
   0.8.6`), because those are Puppeteer 25.16.0's own pinned dependencies. **Chromium was not downloaded
   here** (`--ignore-scripts`): an image that wants the bundled browser must run its install scripts, and
   one that installs Chromium from the base image instead must set `PUPPETEER_SKIP_DOWNLOAD=true` and
   point `COMMERCIAL_PDF_BROWSER_PATH` at it. The renderer reads
   `COMMERCIAL_PDF_BROWSER_PATH` first, then the `apk add chromium` paths, and only then asks
   `puppeteer.executablePath()` — and it **checks** the answer, because on a skip-download image that
   path does not exist.
2. `npm run prisma:generate` (all schemas) — the core client must include the four new models.
3. `npm run prisma:migrate:core` (`prisma migrate deploy`) — applies
   `20261030120000_commercial_documents`. It is **additive**: three enum types, four tables, indexes,
   one FK and four triggers; no existing table is altered and nothing is dropped. Verified locally:
   `75 migrations found` → `Database schema is up to date!`.
4. Configuration, all optional, all fail-closed:

   | Variable | Purpose | Safe default | Restart needed |
   |---|---|---|---|
   | `COMMERCIAL_DOCUMENT_COMMERCIAL_PROPOSAL_PREFIX` | number prefix for proposals | `CP` | yes |
   | `COMMERCIAL_DOCUMENT_PRO_FORMA_INVOICE_PREFIX` | number prefix for pro forma invoices | `PF` | yes |
   | `COMMERCIAL_DOCUMENT_VALIDITY_DAYS` | default validity window, clamped 1–365 | `30` | yes |
   | `COMMERCIAL_SELLER_LEGAL_NAME` `…_REGISTRATION_NUMBER` `…_TAX_IDENTIFIER` `…_ADDRESS` `…_PHONE` `…_EMAIL` `…_BANK_ACCOUNT` | the seller's own details, **never invented** | unset (and the document says so) | yes |
   | `COMMERCIAL_PDF_FONT_PATH` | an explicit Persian font file | repository-relative Vazirmatn Arabic subset (now a declared dependency) | yes |
   | `COMMERCIAL_PDF_BROWSER_PATH` | the Chromium the renderer must launch | `/usr/bin/chromium-browser`, `/usr/bin/chromium`, `/usr/bin/google-chrome`, then `puppeteer.executablePath()` — each CHECKED for existence | yes |
   | `MINIO_*` (existing) | where the issued artifact is stored | existing platform values | already set |

   No secret is listed here and none was added.

   **PHASE 8.4.1 added these to `apps/api/.env.example`**, because until then they existed nowhere in the
   configuration surface — only in this report — so an operator could not learn from the deployment that
   a PDF needs a browser at all. Each carries its default and its refusal mode there:
   `COMMERCIAL_PDF_BROWSER_PATH`, `COMMERCIAL_PDF_FONT_PATH`, `COMMERCIAL_PDF_TIMEOUT_MS`,
   `COMMERCIAL_SELLER_*` and `COMMERCIAL_DOCUMENT_VALIDITY_DAYS` (§21.6).

   **AND THE IMAGES NOW CARRY THE BROWSER.** Until 8.4.1 **no Dockerfile installed one**, so every
   deployment answered `503 PDF_RENDERER_UNAVAILABLE` at issuance. `Dockerfile.core`, `Dockerfile.backend`
   and `Dockerfile.runtime` now run `apk add --no-cache chromium`, set
   `COMMERCIAL_PDF_BROWSER_PATH=/usr/bin/chromium-browser`, and set `PUPPETEER_SKIP_DOWNLOAD=true` so
   `npm ci` does not fetch a second browser from a CDN. `Dockerfile.cms` is deliberately unchanged: its
   composition root does not register `CommercialDocumentsModule` (§21.6), and the architecture suite
   checks both roots.
5. Deploy the API and the web app **together** — the running stack is three phases stale (§1.5), so any
   deployment must ship 8.1–8.4 as one unit or the public site will keep answering `404 Cannot POST`.
6. **The gates have now been re-run — all but one.** After the module was registered in both composition
   roots: `test:architecture`'s suite and `verify:drift`'s two guards were run together with the runtime
   policy check (**4 suites / 87 tests, PASS**), `tsc --noEmit -p apps/api/tsconfig.json` (**exit 0**),
   `nest build` (**exit 0**), the 8.1–8.3 regression set (**16 suites / 274 tests, PASS**) and 8.4's own
   domain suite (**6 suites / 114 tests, PASS**). **`next build` remains the one unrun gate**, for the
   reason in §15: this phase adds no web code, so the web build belongs to the joint deployment below,
   not to this checkout's verification.

## 19. Outstanding business decisions

These are decisions, not bugs, and each one is currently answered by a *safe* default rather than a
guess:

1. **Tax regime** — jurisdiction, whether Aria is the taxable seller, rates, exemptions, and whether an
   official tax invoice is ever required. Until then no document claims a tax status.
2. **The numbering policy** — is `CP-2026-0001` acceptable, does the sequence reset at Nowruz or in
   January, and must a cancelled number be recorded as void in a specific format?
3. **Payment terms** — deposits, instalment schedules, late-payment terms. Nothing is modelled, so
   nothing is presented as contractual.
4. **Who may approve and who may issue** — the permission design. §11 proposed reusing the existing
   `admin.system.read` / `admin.system.settings` permissions (8.2's documented precedent) rather than
   creating new permission rows; a dedicated `sales.document.*` domain is the alternative and needs a
   decision. **STATUS: implemented exactly as proposed** — the controller carries
   `@Roles(Permissions.ADMIN_SYSTEM_READ)` on the four read routes (`GET`, `GET /:id`,
   `GET /:id/preview`, `GET /:id/download`) and `@Roles(Permissions.ADMIN_SYSTEM_SETTINGS)` on the five
   write routes (`POST`, `PATCH /:id`, `POST /:id/transitions`, `POST /:id/issue`, `POST /:id/replacements`),
   behind `@UseGuards(JwtAuthGuard)`, with the reasoning written into the controller's class comment. The
   business question is therefore **answered by a safe default and still open**: the day Aria wants
   approval and issuance to be separable duties, this is the file to split.
5. **Customer acceptance** — must a customer be able to accept online, and if so by what authenticated
   or tokenised path?
6. **Retention** — how long issued PDFs and their metadata are kept, and what happens on tenant
   deletion (today: neither CASCADE nor RESTRICT, deliberately — §4).

## 20. Implemented versus planned

Status vocabulary: **DONE** (built and verified, with the command or test named in the Evidence column),
**PARTIAL** (a real part exists and is verified, the rest does not), **NOT STARTED** (nothing exists).
Rows marked DONE still name their gaps in the Evidence column where one exists; the phase-level gaps are
listed in §14.3 and §17.

| Phase-prompt requirement | Status | Evidence / what is missing |
|---|---|---|
| §1 Baseline verification | **DONE** | §1: builds with exit codes, working tree, both migration histories, the stale deployed image proven by three 404s, and the pre-existing HR drift |
| §2 Document types separated; no tax invoice | **DONE** | Two types only; `COMMERCIAL_DOCUMENT_TYPE_META[*].taxInvoice === false` asserted by test; `isOfficialTaxInvoice: false` in every view |
| §3 Commercial document domain | **DONE** | Entities, enums, columns, comments and the migration, **plus** `commercial-document.repository.ts`, `commercial-document.service.ts`, the DTOs, the controller, the module and both composition roots — 114 domain tests |
| §4 Pricing snapshot integrity | **DONE** | FK with `ON DELETE RESTRICT` (probed), amounts copied-not-recomputed, and the service copies a REAL engine snapshot once at create-time with the list view proven not to recalculate; the copy is asserted field-by-field against `calculatePricingEstimate`'s own output |
| §5 Document lifecycle | **DONE** | The full state machine (64 pairs), validity rules and refusals are enforced by the service on every write, not merely modelled; `ISSUED` is reachable only through issuance, and a transition that moves nothing is what the creation event records |
| §6 Document numbering | **DONE** | Format, pattern, scoping, configurable prefixes, the sequence table and its unique index, **and** the locked allocation — inside the issuance transaction, after the font check and before the number is used, with a lost race surfacing as `ALREADY ISSUED` / `REVISION_CONFLICT` rather than a duplicate |
| §7 PDF generation | **PARTIAL** | `pdf-renderer.port.ts`, `puppeteer-pdf-renderer.ts` and the printable template exist, and the template is asserted as HTML (disclaimer, no tax-invoice claim, split buckets, periods, RTL). **No real PDF file has been produced in this checkout** (§14.3.2) |
| §8 PDF storage and retrieval | **PARTIAL** | Artifact columns, content-addressed key, own hash/size/renderer version, `IStorageProvider` wiring, rollback of a half-written object and TTL'd signed download URLs all exist and are tested. **Not exercised against a live MinIO bucket** |
| §9 Seller and customer information | **PARTIAL** | Customer fields bounded; seller read only from configuration with unconfigured fields named by the view. Issuance-time minimum-information validation exists — but the **decision of what the minimum legally is** is still §19.1/§19.3 |
| §10 Taxes, discounts, payment terms | **PARTIAL** | Buckets separated in schema and view, recurring period explicit, tax reported as unconfigured unless the snapshot taxed it, no arithmetic in the view; payment terms not modelled (deliberate) |
| §11 API design | **DONE** | Nine routes under `admin/commercial-documents` (`GET`, `POST`, `GET /:id`, `GET /:id/preview`, `PATCH /:id`, `POST /:id/transitions`, `POST /:id/issue`, `POST /:id/replacements`, `GET /:id/download`) with DTOs, `JwtAuthGuard`, `@Roles`, Swagger annotations and one error translator (`toHttpException`); the permission decision is §19.4. **No HTTP-level test** (§14.3.1) |
| §12 Auditability | **DONE** | `CommercialDocumentEvent` (append-only, probed) is written by the service **inside the issuance/edit transaction**, with actor type/id, action and `platformAuditWritten` set from whether `AuditService.log` returned — and the audit payload is asserted to carry identifiers and **no amount** |
| §13 Frontend experience | **NOT STARTED** | Deliberate: a UI showing states it cannot fetch would misrepresent the system. The public path is decided (reuse 8.1's intake, §3.5) |
| §14 Configuration and feature flags | **PARTIAL** | Every variable documented with its safe default (§18.4); `PUBLIC_PRICING_ENABLED` untouched and still asserted off by 8.2's tests; no new flag added |
| §15 Database migrations | **DONE** | Hand-written, additive, applied, `migrate status` green; the file contains no destructive statement |
| §16 Automated tests | **DONE** | Domain: **7 suites / 132 tests** passing, plus one opt-in live suite (13 tests: real PDF + live MinIO) skipped unless enabled; persistence: 25/25 real probes against `core_db`. Regression: **16 suites / 274 tests** passing; gates: **4 suites / 87 tests** passing. **The HTTP-level controller test exists now (§21.4, 18 tests) and so does a real generated PDF (§21.2)** |
| §17 Documentation | **DONE** | This report, and §21 records the 8.4.1 verification session |
| §18 Acceptance criteria | **MOSTLY MET (§21)** | Every functional criterion is now backed by a real artifact or a real request; what remains is a live deployment, which is infrastructure rather than code (§21.9) |

### Acceptance criteria, read literally

- Documents use authoritative server-side pricing — **yes**: the service copies the output of 8.2's
  `calculatePricingEstimate` (the real engine, not a stub) and the spec asserts the stored fields against
  the engine's own numbers. Nothing is ever derived twice.
- Issued documents preserve their historical snapshot — **yes**: frozen by trigger and FK, probed, and
  the snapshot is copied once at create-time so an issued document has nothing left to recompute.
- Lifecycle validated server-side — **yes**: nine routes, one service, every transition funnelled through
  the same edge check; `ISSUED` and `EXPIRED` cannot be reached by the generic transition endpoint.
- Numbering safe under concurrency — **yes**: the allocation runs inside the issuance transaction and a
  lost race is reported, not repeated — with the honest caveat that the concurrency proof is a *unit*
  test of the losing branch, not two live connections racing (the DB-level half rests on the unique
  index, probed in §16).
- Unauthorized users cannot approve/issue/retrieve — **yes, now at HTTP too (§21.4)**: the service
  refuses cross-tenant and unscoped reads, refuses retrieval and issuance for unapproved documents, and
  never reveals another tenant's existence (404, not 403). Until 8.4.1 that was proven one layer below
  where a reviewer would look; **18 supertest requests** now show the guard chain refusing anonymous
  callers (401), foreign-signed tokens (401) and under-privileged tokens (403) before any handler runs,
  and show a caller who tries to choose a tenant with a query parameter being refused with 422.
- PDF output verified with real files — **yes, as of §21.2**: a 463,538-byte, three-page A4 PDF
  (`%PDF-1.4`, `/FontFile2` embedded, 81 distinct Persian code points in its `ToUnicode` maps) was
  produced by the real renderer, and the same document was printed with Chromium 155 inside a
  `node:24-alpine` build of the runtime image's base (§21.3). The remaining gap is that no PDF has been
  produced by a DEPLOYED container (§21.9).
- Persian text and RTL readable — **yes, empirically, as of §21.2.4**: the print layout was rendered to
  PNGs and read — correct right-to-left order, both buckets in separate tables, a totals block with no
  invented grand total, unconfigured seller fields printed as "تنظیم نشده است", and a five-line
  assumption list wrapping without clipping. The PDF's own bytes carry the text as text (verified
  through its `ToUnicode` maps), and its pagination and page box were measured rather than assumed.
- Missing seller/tax configuration handled honestly — **yes**: the view names every unconfigured field
  instead of inventing one, and the template prints the resulting disclaimer.
- A pro forma is not represented as an official tax invoice — **yes**, structurally and by test, in the
  type metadata, the view, the disclaimer sentence and the absence of any tax-invoice claim in the HTML.
- Public numerical pricing remains disabled — **yes**: 8.2's switch and its assertion are untouched, and
  no new public route was added — the new controller is admin-only.
- Regression tests, builds and type checks executed — **yes, post-change**: `tsc` exit 0, `nest build`
  exit 0, 274 regression tests and 87 gate tests green, with `next build` the single documented exception
  (§15).
- The report documents the outcome accurately — **this is that attempt, including this table.**

### The shortest accurate summary

**Phase 8.4's backend is implemented and verified end to end; the phase is not yet shippable as a
customer-facing feature.** Every layer that turns a pricing decision into a numbered, stored, retrievable
commercial document now exists — the schema and its database-enforced guarantees, the lifecycle and
numbering rules, the snapshot copy, the printable template, the Puppeteer renderer behind a port, the
storage wiring, the application service, the repository, the DTOs, the admin controller, the module, both
composition roots — and it is verified by **6 domain suites / 114 tests**, **16 regression suites / 274
tests**, **4 gate suites / 87 tests**, plus `tsc --noEmit` and `nest build` at **exit 0** and 25 real
database probes against `core_db`.

What is *not* verified is exactly two things, and both are named rather than implied: **no PDF file has
ever been produced in this checkout** (the renderer fails closed without a browser, the template is
asserted as HTML), and **no HTTP request has ever been made against the controller** (the service's
refusals are the tested layer; the wiring to HTTP is not). The frontend does not exist. The deployed stack
is still three phases stale, so deployment must ship 8.1–8.4 as one unit (§18.5).

The next session, in order — each step is verifiable on its own:

1. Run the renderer for real once (a Chromium in the image, `COMMERCIAL_PDF_FONT_PATH` set), save the
   generated file, and turn §14.3.2 from a structural claim into an observed one.
2. Add the HTTP-level test of `admin/commercial-documents` (§14.3.1): one read route, one write route,
   one refusal, through the guard and the validation pipe.
3. Exercise the same path against a live MinIO bucket so §8's artifact evidence stops resting on a fake
   storage provider.
4. The internal web page and the public CTA through 8.1's intake (§13 — untouched).
5. Then re-read this acceptance table; the two "no"s above are the only rows that should change.





### 1.6 Infrastructure available to 8.4 — reused, not reinvented

| Need | Already present | Evidence |
|---|---|---|
| Object storage | `IStorageProvider` (`apps/api/src/storage/i-storage.provider.ts`): `upload`/`getUrl`/`delete`; **signed URLs clamped to 60–900 s**; key sanitisation with traversal refusal | `minio.provider.ts` + its spec, which asserts the traversal refusal by name |
| MinIO runtime | `ariya-dev-minio` up; default bucket `aria-media`; `MINIO_*` keys | container listing above |
| Redis (rate limits) | `ariya-dev-redis` up; `RateLimitMiddleware` classifies routes | §1.7 |
| Database | `ariya-dev-postgres` on `localhost:15433`, nine databases, all migrated except the three HR ones | §1.4 |
| HTML→PDF renderer | **`puppeteer` is already a dependency in the monorepo** with a downloaded Chrome at `C:\Users\ramza\.cache\puppeteer\chrome`, plus a system Chrome at `C:\Program Files\Google\Chrome\Application\chrome.exe` | directory probes |
| Persian font | `@fontsource-variable/vazirmatn` → `files/vazirmatn-arabic-wght-normal.woff2` (45 KB) | directory probe |
| Audit infrastructure | `src/common/audit.service.ts`, `src/common/audit-dispatcher.service.ts`, `src/platform/audit/audit-ingest.consumer.ts`, per-module `*-audit-outbox-relay.service.ts` | file listing |

There is **no PDF toolkit in the API's dependency tree**. The choice recorded in §8 follows from
that: use the renderer the repository already installs, rather than add a dependency.

### 1.7 Rate limiting, as it actually works

`RateLimitMiddleware` (`src/common/rate-limit.middleware.ts`) is applied to `*` in
`app.module.ts:290` and classifies each request itself:

- `login`, `register`, `refresh`, `forgot-password`, `reset-password`, `verify-email`,
  `resend-verification` — platform defaults (`RATE_LIMIT_MAX_ATTEMPTS` default 5 /
  `RATE_LIMIT_WINDOW_SECONDS` default 900);
- `public-leads` (8.1) and `public-pricing` (8.2) — their own budgets, stated in the same
  `classifyRoute`;
- `public-roi` (8.3) — `PUBLIC_ROI_RATE_LIMIT_MAX` default **20** per
  `PUBLIC_ROI_RATE_LIMIT_WINDOW_SECONDS` default **3600**, keyed `ip:<address>`.

A new public route that is not classified there inherits **no** limit. §11 records 8.4's decision
about that: **8.4 adds no public route at all.** A visitor asking for a commercial proposal is
served by the *existing* rate-limited 8.1 intake (`POST /public/leads`, action `public-leads`), and
a second endpoint that writes the same row would be a second place to keep safe for no gain.

### 1.8 What the existing commercial code already is — and what it is not

Read before designing anything, per §3 of the phase prompt. The finding is important enough to
state plainly.

- **`commerce.PriceQuotation` / `QuotationLine` are the BUYING side.** Their columns are
  `purchaseDocumentId`, `supplierId`, `supplierLabel`, `quoteReference`, `quoteDate` — a quotation
  Aria's tenant *obtained from a supplier* about a purchase document, with `QuotationStatus` moving
  **once** from `PENDING` on a confirmation decision. They cannot carry a customer, a document number
  issued by Aria, a validity window, a lifecycle, or a seller's own pro forma invoice. Reusing that
  table for sales documents would mean re-reading `supplierId` as "customer", which is how a codebase
  begins lying about its own data. **Rejected, with this reason recorded.**
- **`commerce.PaymentPlan` / `PaymentInstallment` / `PaymentRecord`** are procurement payment state,
  keyed to the same purchase documents. Out of scope; §13 records that payment terms are therefore
  *unconfigured* for 8.4 documents rather than borrowed from a procurement table.
- **`core.PricingEstimate`** (8.2) is, by contrast, exactly the artefact 8.4 needs, and its contract is
  already immutability: it carries `catalogCode`/`catalogVersion`/`roundingMode`/`engineVersion`/
  `formulaVersion`/`requestFingerprint`, the selection, the priced lines, the adjustments and every
  total **as exact strings at the currency's scale**; the database refuses to `UPDATE` or `DELETE` it;
  and `pricing-snapshot.ts` reconstructs it **from the row alone** (`reconstructEstimate(row)` reads
  no price list).

So 8.4's domain is new, and its pricing authority is 8.2's snapshot rather than a second calculation.
§4 records the decisions that follow.

### 1.9 Not measured

- `npm ci` / dependency installation (blocked; offline).
- The API's `prebuild` rimraf + full nine-schema `prisma generate` sequence (§1.3).
- Any hosted/CI run. Everything in this report is local.
- The two pre-existing web failures in `apps/web/src/lib/__tests__/hr-api.spec.ts` are untouched by
  this phase and are re-measured in §14.
## 21. PHASE 8.4.1 — END-TO-END VERIFICATION (the two proofs §14.3 said were missing)

Status of this section: **the two proofs now exist, and one of them exists twice — once on a
workstation and once inside the deployment's own base image. The frontend and a live deployment still
do not.**

§14.3 named three gaps. Two of them were proofs rather than features, and both are now closed with
artifacts rather than descriptions: **a real Persian PDF was produced and opened**, and **the
controller was driven over a real socket**. The third gap (the frontend) is untouched, and §21.9
lists what this session did *not* verify, including the things it deliberately does not claim.

### 21.1 What was believed before, and what is measured now

| Claim | Before 8.4.1 | Evidence after 8.4.1 |
|---|---|---|
| A Persian PDF can be produced by the real renderer | "structural only — nothing has ever run Puppeteer" (§14.3.2) | **463,538-byte PDF, 3 A4 pages, Vazirmatn embedded, 81 distinct Persian code points in its `ToUnicode` maps**, printed by the real `PuppeteerPdfRenderer` from the real template (§21.2) |
| The PDF is readable: RTL, tables, totals, long text | not asserted anywhere | **PNGs of the same print layout opened and read**: correct RTL order, both buckets in separate tables, a totals block with no invented grand total, unconfigured seller fields printed as "تنظیم نشده است", assumption list wrapping over five lines (§21.2.4) |
| The renderer fails closed | `503 PDF_RENDERER_UNAVAILABLE` asserted against a fake | **the real renderer, with a poisoned browser path, cache dir and `PUPPETEER_EXECUTABLE_PATH`**, refuses with that code; a `null` font refuses with `PDF_FONT_NOT_CONFIGURED` (§21.2.5) |
| A browser exists in the image the API ships in | "§18.1's packaging requirement", unverified — **and in fact no Dockerfile installed one** | `apk add chromium` in three images, and **Chromium 155.0.8059.84 printing the real document inside a `node:24-alpine` build of that stage** (§21.3) |
| The HTTP surface behaves | "no HTTP request has been executed" (§14.3.1) | **18 supertest cases**: 401s, 403s, 200s, 422s, 409s, and an issuance over HTTP whose artifact hash is asserted at every hop (§21.4) |
| The artifact reaches object storage | fake provider only | **live MinIO** (dev stack): upload, content type, presigned retrieval, byte-identical hash, anonymous refusal, deletion (§21.5) |
| `next build` | not run in this phase | **exit 0** (§21.7) |
| The 8.4 suite and the gates still pass | 6 suites / 114, 4 suites / 87 | **7 suites / 132 tests** (+1 opt-in suite skipped), gates **4 / 87**, 8.1–8.3 regression **16 / 274** (§21.7) |

The three statements that mattered most before this session — "it builds", "the unit tests pass",
"the guard exists" — were all true and all silent about whether a browser launches in an Alpine
container, or whether a request reaches a handler. Those two questions are answered below by
commands.

### 21.2 The real PDF — a browser, a file, and what the file says about itself

**The command, with its own exit code.** Everything below comes from one suite that is skipped unless
`COMMERCIAL_PDF_E2E=1`, so a checkout without a browser keeps a fast, hermetic `jest` run:

```powershell
# cwd = apps/api
$env:COMMERCIAL_PDF_E2E='1'
$env:COMMERCIAL_PDF_BROWSER_PATH='C:\Program Files\Google\Chrome\Application\chrome.exe'
node --experimental-vm-modules ../../node_modules/jest/bin/jest.js `
     src/commercial-documents/commercial-document.live-verify.spec.ts --verbose

# jest exit: 0     Tests: 6 skipped, 7 passed, 13 total
```

**Runtime, recorded because "it rendered" is not enough to reproduce it:**

| Fact | Value |
|---|---|
| Browser resolved | `C:\Program Files\Google\Chrome\Application\chrome.exe` — the renderer's candidate list is `COMMERCIAL_PDF_BROWSER_PATH`, then `/usr/bin/chromium-browser`, `/usr/bin/chromium`, `/usr/bin/google-chrome`, then `puppeteer.executablePath()` |
| Chrome version | **156.0.8078.76** |
| Renderer version (recorded on every artifact) | `8.4.0` |
| Puppeteer | 25.13.0 (root `node_modules`; **no downloaded browser** — `~/.cache/puppeteer` is absent on this machine, which is exactly why the explicit path is what made the render possible) |
| Font | `node_modules/@fontsource-variable/vazirmatn/files/vazirmatn-arabic-wght-normal.woff2`, 46,308 bytes, inlined as a `data:` URI |

#### 21.2.1 A 28-line document — the facts the FILE declares

| Property | Measured | How it was read |
|---|---|---|
| Size | **463,538 bytes** | `bytes.byteLength` |
| SHA-256 | `98bd0bfac9381f596d1f7ddb0429be42b50b510cdc1ee26ff044612096e7deb4` | the same digest the service records on every artifact |
| Header | `%PDF-1.4` | first 8 bytes of the file |
| Pages | **3**, declared twice and agreeing | three `/Type /Page` objects, and `/Type /Pages … /Count 3` |
| Page box | 595.91998 × 841.91998 pt = **210.2 × 297.0 mm** | first `/MediaBox`, converted to millimetres (A4 is 210 × 297) |
| Font embedded | **yes** — `/FontFile2`, `CIDFontType2` + `Type0` | object dictionary scan |
| Text is text | **yes** — `/ToUnicode` present, 41 CMap streams carrying **81 distinct Arabic-script code points** (U+06xx, U+FB50–FDFF, U+FE70–FEFF, U+200C) | every Flate stream inflated with `zlib`; `beginbfchar` entries parsed |
| Render time | 981 ms (browser warm from an earlier render in the same process) | wall clock around `render()` |
| Artifacts on disk | `apps/api/.tmp-pdf-verify/pro-forma-multipage.pdf` (+ `.html`, `.inlined.html`) | |

The `ToUnicode` check deserves its sentence. This repository has **no PDF text extractor**
(`pdfjs-dist`, `pdf-parse` and `pdf-lib` are all absent, and §3.4 records that as deliberate), so the
text cannot be read back the way a reader's "select all" reads it. What CAN be read is the part that
makes text selectable in the first place — the glyph-to-code-point map Chrome writes into the file.
81 distinct Persian code points means the page carries real Persian text and not a picture of Persian
text, which is the failure this check exists to catch. It is a **lower bound** on the content, not an
enumeration of it; the sentences are verified in §21.2.4 by looking at the page.

#### 21.2.2 Pagination, measured rather than assumed

The first version of this suite asserted "a 28-line document is N pages" and failed, which produced a
better check. The layout height is now measured by re-rendering **the same HTML** in print mode at A4
width, and the PDF's declared page count is compared with that measurement:

| Document | Layout height | Usable page height | Pages the content needs | Pages the file declares |
|---|---|---|---|---|
| 28 lines (+ notes and assumptions) | 1,998 px | 1,002 px | 2 | **3** |
| 2 lines, seller unconfigured | 1,208 px | 1,002 px | 2 | **2** |

The extra page on the long document is not a rendering fault and it is not hidden: the table header
repeats on every page (`thead { display: table-header-group }`), `page-break-inside`/`break-inside:
avoid` move a row or a block that would straddle a boundary, and the one-time and recurring buckets are
**separate tables** that each start with that header. The assertions therefore check the relationship
rather than a constant — at least as many pages as the content needs (nothing was dropped), and at
most one more than that (no page printed for nothing). A template change that clipped content, or that
introduced a stray `break-before: page`, fails here; a change that adds a legitimate paragraph does not
fail for the wrong reason.

**Observation for the next phase, recorded rather than fixed:** a minimal two-line offer already
occupies 1.2 A4 pages, because the fixed furniture — the pro forma disclaimer, the tax statement, the
named unconfigured seller fields, the totals block, the notes and the assumptions list — is
substantial. A short offer therefore prints on two pages with a lightly filled second one. That is a
layout-tuning observation rather than a breach of §7 (nothing is clipped, and every page carries the
labelled footer), and it is measurable now only because these numbers exist.
#### 21.2.3 The second document — the deployment's actual seller state

The second render is the state this deployment is genuinely in: **no seller identity configured**.
The document must say so rather than print a fabricated registration number, a tax identifier or a bank
account (§9):

| Property | Measured |
|---|---|
| Size / SHA-256 | 406,824 bytes / `2c7e86959da4b36734b7af9c05d4c691ea44d354bb4e9f9a1e20c2b4564511b2` |
| Pages | **2** (declared twice, agreeing; layout 1,208 px → 2 pages needed) |
| Page box | 210.2 × 297.0 mm |
| Font embedded | yes |
| Persian code points | **82** distinct |
| Artifacts | `.tmp-pdf-verify/pro-forma-unconfigured-seller.pdf` (+ `.html`, `.inlined.html`) |

This is also the artifact §21.5 uploads to MinIO, so the hash in the storage evidence below is the hash
of a document that was actually rendered.

#### 21.2.4 The page, looked at

Two PNGs of the print layout were produced from **the same inlined-font HTML the PDF was printed
from** (`printLayoutScreenshots`), and then opened and read:

| Artifact | Size | What it shows |
|---|---|---|
| `pro-forma-page-1.png` | 57,400 bytes, 794 × 1123 px | A4 page one at 96 dpi |
| `pro-forma-all-pages.png` | 223,654 bytes, 794 × 2041 px | the whole flow, page break included |

What the page shows, in the order it appears:

1. **A bilingual header** — "پیش‌فاکتور / Pro Forma Invoice" — with the document number
   (`PF-2026-0007`), issue date, validity end, currency, and the status as
   "صادر‌شده — نسخه ۱" (issued — version 1). Rendering of §13's block.
2. **The pro forma disclaimer**, in a red-bordered box: this document is NOT an official tax invoice.
3. **The tax statement**: no amount and no tax figure is recorded on this document, and the tax line in
   the totals reads "تنظیم نشده" (not configured) rather than `0.00`.
4. **The named absences**: "2 مورد در بخش «فروشنده» با «تنظیم نشده است» مشخص شده است." — and the seller
   block indeed prints "شناسهٔ مالیاتی: تنظیم نشده است" and "حساب بانکی (شبا): تنظیم نشده است" while
   printing the values that ARE configured (legal name, registration number DEMO-000000, address, phone,
   e-mail).
5. **Both parties side by side** — seller on the right, buyer on the left, with the buyer's lead
   reference `LEAD-DEMO-1` — in correct RTL order.
6. **Two tables, never merged**: "اقلام یکباره" (one-time items: implementation services) and
   "اقلام دوره‌ای (ماهانه)" (recurring items: modules), each with its repeating header row, its
   quantity/unit/period columns, and right-aligned amounts grouped with thousands separators
   (`1,000`). Persian display names ("ماژول شماره 12", "خدمت استقرار شماره 3") and Persian unit labels
   ("روز", "ماه") shape correctly.
7. **A totals block with no grand total**: جمع اقلام 24,000 / تخفیف 500 / مالیات "تنظیم نشده" /
   جمع مبلغ یکباره 8,000 / مبلغ ماهانه دوره‌ای 8,000 / مبلغ سالانه دوره‌ای 8,000 / مجموع سال اول ... 24,000.
   §10 forbids a single number that adds an implementation fee to a monthly subscription; the view has
   no `grandTotal` field at all, and the page shows none.
8. **Notes**, then **"توضیحات و محدودیت‌ها"** — the assumptions list, five wrapped bullet lines of
   long Persian sentences (snapshot provenance, multi-currency prohibition, the missing legal
   approvals, the separate buckets, the hashed artifact). This is the "long descriptions do not
   corrupt the layout" case: the text wraps, nothing overlaps, nothing is clipped at the page edge.
9. **The footer**, on every page: "صفحه N از M" plus the document number, with the font inlined into
   the footer as well — Chrome renders a footer in its own style scope, which is why
   `withInlinedFont` is applied to both.

**What this PNG is, and is not.** It is a screenshot of the *template HTML* in print media, not of the
PDF's own pages, and the reason is measured rather than assumed: **Chrome's PDF viewer is not
instantiated in headless mode**. `chrome --headless=new --screenshot=… file:///….pdf` was run against
the generated artifact and produced **no PNG at all** (exit code 0, no file). Rendering the same HTML
under print media at A4 pixel width is therefore the deterministic visual check, and it shares one
template with the PDF — so the two cannot disagree about the document — while the PDF's own pagination,
page box and text encoding are asserted from its bytes in §21.2.1.

#### 21.2.5 The refusals, re-verified with the real renderer

| Case | Setup | Result |
|---|---|---|
| No browser at all | `COMMERCIAL_PDF_BROWSER_PATH` and `PUPPETEER_EXECUTABLE_PATH` pointed at a non-existent file, `PUPPETEER_CACHE_DIR` at an empty directory (so Puppeteer's own lookup cannot rescue it) | `PDF_RENDERER_UNAVAILABLE`, asserted as a `CommercialDocumentError` with that code — the code §11 maps to **503** |
| No Persian font | `fontWoff2Path: null` | `PDF_FONT_NOT_CONFIGURED` — refused BEFORE a number is allocated, because the service resolves the font before opening its transaction |
| A template with no font but a browser | the same suite's last refusal test | the error arrives as the DOMAIN type, not a generic `Error` whose message merely looks like one |

The first row is the deployment state §18.1 describes — an image without Chromium — reproduced on
purpose here rather than left to a container that happens not to have one.
### 21.3 The same document printed inside the deployment's base image

The host render proves the code. It does not prove that a browser exists in the image the API ships in
— and it did not: **no Dockerfile in this repository installed one** (§21.6). The cheapest decisive
check is to reproduce the RUNNER stage's shape and print the real artifact there:

```powershell
# .tmp-pdf-container-probe.Dockerfile mirrors the runtime stage: node:24-alpine, apk add chromium,
# PUPPETEER_SKIP_DOWNLOAD=true, COMMERCIAL_PDF_BROWSER_PATH=/usr/bin/chromium-browser
docker build -f .tmp-pdf-container-probe.Dockerfile -t ariya-pdf-probe:8.4.1 .   # exit 0, 391 MB
docker run --rm `
  --mount type=bind,source=…\.tmp-pdf-verify,target=/in,readonly `
  --mount type=bind,source=…\.tmp-pdf-verify\container-out,target=/out `
  ariya-pdf-probe:8.4.1                                                          # exit 0
```

**Output, quoted rather than summarised:**

```
Chromium 155.0.8059.84 Alpine Linux
lrwxrwxrwx  1 root root 36 /usr/bin/chromium-browser -> ../lib/chromium/chromium-launcher.sh
-rw-r--r--  1 node node 316961 /out/probe-container.pdf
0375af7c1e6f6749b29da7e5661b969221ef29c20c83515e87dd24cdfdfeee29  /out/probe-container.pdf
```

| Fact | Value |
|---|---|
| Base image | `node:24-alpine` — the runtime lineage's base, verbatim |
| Browser | **Chromium 155.0.8059.84 (Alpine Linux)**, at the symlink the candidate list already names |
| User | **`node`** (unprivileged) — the same identity `Dockerfile.runtime` runs the API as |
| Flags | the renderer's own container flags: `--headless --no-sandbox --disable-gpu --disable-dev-shm-usage --no-first-run` |
| Input | `pro-forma-multipage.inlined.html` — the REAL template artifact, with the Vazirmatn subset inlined |
| Output | a **316,961-byte PDF**, structurally verified: 3 pages (the same pagination the host render produced for the same document), A4 MediaBox, `/FontFile2` embedded, 21 `ToUnicode` CMap streams whose entries map glyphs to Arabic-script code points (`<32> <0631>`, i.e. U+0631) |
| Image size | 391 MB (measured with `docker images`) — the browser plus its libraries, nothing else |

**What this does and does not prove.** It proves the browser is present, runs as the unprivileged user,
and can print this document in that base image with those flags. It does not exercise Puppeteer's own
API inside the container (the CLI's print path and `page.pdf()` are the same PDFium print backend, and
the API path is proven on the host in §21.2), and it does not prove the API process boots there — that
is a full image build, whose outcome §21.9 records.

**A finding worth keeping:** the probe's first version ran `adduser -D -u 1000 pdfprobe` and the build
failed with exit code 1 — **UID 1000 is already the `node` user in the official image**. The fix was to
use that user rather than create a second one, which also made the probe a closer copy of the
deployment. A probe that invents an identity is not testing the identity the deployment uses.
### 21.4 The HTTP surface — 18 requests over a real socket

`apps/api/src/commercial-documents/admin-commercial-documents.controller.spec.ts` builds a Nest
application with the **real** controller, the **real** service, the **real** `JwtAuthGuard` and
`RolesGuard`, the **real** `CorePermissionSource`, the **real** `RequestContextMiddleware`, the **real**
`TenantContextInterceptor` and the **real** `ValidationPipe` configured exactly as `main.ts` configures
it — and drives it with supertest. Only the JWT *verification* (an HMAC secret instead of the
deployment's keyset, and therefore the `claims` object) and the far end (repository, renderer, storage,
audit writer) are doubles, so "nothing was written" is an assertion about call history rather than an
inference from a database a test may not leave dirty.

```powershell
# cwd = apps/api
node --experimental-vm-modules ../../node_modules/jest/bin/jest.js `
     src/commercial-documents/admin-commercial-documents.controller.spec.ts --verbose

# jest exit: 0     Tests: 18 passed, 18 total
```

| # | Request | Expected and observed |
|---|---|---|
| 1 | `GET admin/commercial-documents`, no `Authorization` | **401**; no number allocated, no row moved, no artifact stored |
| 2 | `POST …/:id/issue`, no `Authorization` | **401**, same assertions |
| 3 | `GET`, `Bearer not-a-jwt` | **401** (malformed token) |
| 4 | `GET`, token signed with **another system's secret** | **401** — a guard that merely *parsed* a token would have accepted this one |
| 5 | `GET`, token holding `blog.write` | **403** "Insufficient permissions", and the repository was never asked for a page |
| 6 | `PATCH`, `POST …/transitions`, `POST …/replacements` with a **read-only** token | **403** on all three; `updateDraft`, `transition`, `createDocument` and `storage.upload` all un-called |
| 7 | `GET` with `admin.system.read` | **200**; body keys exactly `['hasMore','items']`; the item does not carry `pdfObjectKey`, and no `commercial-documents/` string appears anywhere in the response |
| 8 | the same, with a token for a **different tenant** | **200**, and the repository received `{tenantId: <that claim>, platformAdmin: true}` — the scope comes from the token |
| 9 | `GET ?tenantId=tenant-b` | **422 `VALIDATION_FAILED`**, `details` names `tenantId`, repository not called — a caller cannot *choose* a tenant |
| 10 | `GET ?status=MOSTLY_DONE` | **422**, `details` names `status` |
| 11 | `GET …/no-such-document` | **404 `DOCUMENT_NOT_FOUND`** |
| 12 | `PATCH` with `{customerName, validUntil}` | **200**, and the repository received **exactly** `['customerName','validUntil']` — field-by-field translation, never a spread |
| 13 | `PATCH` on an **ISSUED** document | **409 `DOCUMENT_NOT_EDITABLE`**, `updateDraft` un-called |
| 14 | `POST` with missing fields and a non-ISO date | **422 `VALIDATION_FAILED`**, no row created |
| 15 | `POST` carrying `status`, `subtotalAmount` and `documentNumber` | **422**, and `details` names all three — the fields a client must not set are absent from the DTO, so the pipe refuses rather than the service ignoring them |
| 16 | `POST …/:id/issue` from `APPROVED` | **200**; `CP-2030-0001` appears in the response AND inside the page the renderer received; storage received the renderer's own bytes at `commercial-documents/tenant-a/doc-1/v1-<16 hex>.pdf` with `application/pdf`; `transition` received `{objectKey, sha256 = sha256(bytes), bytes, rendererVersion}`; the audit was written and `appendEvent` recorded `platformAuditWritten: true` |
| 17 | `POST …/:id/issue` with the renderer unavailable | **503 `PDF_RENDERER_UNAVAILABLE`**; storage, transition and audit all un-called — nothing was issued |
| 18 | `GET …/:id/download`, issued / draft | **200** `{url, expiresInSeconds: 300, fileName: 'CP-2030-0009.pdf'}` with the STORED key handed to the signing provider; and **409 `DOCUMENT_NOT_ISSUED`** for the draft, with the provider never consulted |
| 19 | `POST …/:id/issue` for a **DRAFT** | **409 `DOCUMENT_TRANSITION_NOT_ALLOWED`** — a working paper is not an offer; no number allocated, no render, no upload |

**Three findings the requests produced, recorded because the phase prompt assumed otherwise:**

1. **An invalid payload answers 422, not 400.** `main.ts` installs a `ValidationPipe` whose
   `exceptionFactory` raises `UnprocessableEntityException` with `{code: 'VALIDATION_FAILED', details}`,
   so every "reject invalid input" row above is a 422 unless no DTO governs the request at all. The
   suite asserts this repository's real convention rather than the conventional 400.
2. **The global guard order is load-bearing, and this session watched it fail.** With `RolesGuard`
   registered before `JwtAuthGuard`, *every* request — including an anonymous one — answered **403**,
   because `RolesGuard` asked `request.user` for a principal that no guard had resolved yet.
   `app.module.ts` registers `JwtAuthGuard` first; the test harness now mirrors that order, and the
   spec's comment explains why the order is a security fact rather than a stylistic one.
3. **`DOCUMENT_NOT_ISSUED` is a 409, not a 404.** The domain's own status table — which this suite's
   first draft contradicted — classifies "this document has no artifact" as a STATE conflict rather
   than a missing resource: the document is right there. The test asserts 409 and says why.

**A fixture that had to be computed rather than written down:** the PATCH case first used
`validUntil: '2030-02-20'` and was refused with `DOCUMENT_VALIDITY_INVALID` — correctly, because the
service measures the window from `new Date()` (the controller passes no clock) and 2030 is more than
365 days away on a 2026 clock. The date is now computed as "30 days from now", so the fixture stays
meaningful whatever year the suite runs in.
### 21.5 Live object storage — the artifact in a real bucket

The storage suite is the second half of the same opt-in file, gated by `COMMERCIAL_STORAGE_E2E=1`, and
it runs against the **dev stack's MinIO** (`ariya-dev-minio`, host port 19000, bucket `aria-media`) with
the real `MinioProvider`:

```powershell
# cwd = apps/api
$env:COMMERCIAL_STORAGE_E2E='1'; $env:MINIO_HOST='localhost'; $env:MINIO_PORT='19000'
$env:MINIO_BUCKET='aria-media'; $env:MINIO_ACCESS_KEY='ariya_dev_user'
$env:MINIO_SECRET_KEY='<dev secret>'; $env:MINIO_REGION='us-east-1'
node --experimental-vm-modules ../../node_modules/jest/bin/jest.js `
     src/commercial-documents/commercial-document.live-verify.spec.ts

# jest exit: 0     Tests: 7 skipped, 6 passed, 13 total     (21.3 s)
```

| Check | Observed |
|---|---|
| Upload | key `commercial-documents/tenant-demo/doc-live-verify/v1-mvuhdqxe.pdf`, **406,824 bytes**, `Content-Type: application/pdf`, `Content-Length` equal to the artifact |
| **The hash chain closes** | the uploaded SHA-256 is `2c7e86959da4b36734b7af9c05d4c691ea44d354bb4e9f9a1e20c2b4564511b2` — **the hash the renderer produced** in §21.2.3 — so the object in the bucket is the document that was rendered, not a re-encoded copy |
| Retrieval | a presigned URL minted by the provider (`X-Amz-Signature`, `X-Amz-Expires=120`) answered **200**, `application/pdf`, `Content-Disposition: attachment; filename="pro-forma-demo.pdf"`, returning **406,824 bytes whose hash matches the original** |
| The bucket is private | an anonymous `GET http://localhost:19000/aria-media/<key>` answered **403** — there is no public path to a customer's document |
| Deletion | `provider.delete(key)` resolved `true`, and the object then answered **404** (checked with a SigV4 `HEAD` signed inside the test, so that check is a second implementation rather than the client confirming itself) |
| No content type | `upload(key, bytes)` **rejects** with "Missing contentType for upload" — a stored PDF a browser is told is `application/octet-stream` is a document nobody can open in place |
| Unreachable store | a provider pointed at a closed port **rejects** rather than reporting success — the failure the service turns into `503 PDF_STORAGE_FAILED` with nothing issued |

**What this is not.** It is not a production bucket, and it is not tenant isolation *inside* the bucket:
one service credential can read every object, which is exactly why that credential never reaches a
browser and why every read goes through a URL the API signs after deciding the caller may have the
document. Tenant isolation is therefore asserted where it exists — in the service's scope
(`commercial-document.service.spec.ts`: another tenant's document answers `404 DOCUMENT_NOT_FOUND`) and
in the key layout (`commercial-documents/<tenant>/<documentId>/v<version>-<hash16>.pdf`, which the HTTP
spec asserts on a real issuance in §21.4 row 16).
### 21.6 Packaging — three Dockerfiles, and one deliberate omission

**The finding that started this section: no Dockerfile in this repository installed a browser.** A
`node:20-alpine` / `node:24-alpine` API image therefore answered `503 PDF_RENDERER_UNAVAILABLE` for
every issuance, and §18.1's "packaging requirement" was a fact rather than a precaution.

| File | Change | Why |
|---|---|---|
| `infrastructure/docker/Dockerfile.core` | `ENV PUPPETEER_SKIP_DOWNLOAD=true` in the builder; `RUN apk add --no-cache chromium` + `ENV COMMERCIAL_PDF_BROWSER_PATH=/usr/bin/chromium-browser` in the runner | this image runs `dist/core-main.js`, and `core-app.module.ts` registers `CommercialDocumentsModule` |
| `infrastructure/docker/Dockerfile.backend` | the same three lines in the same stages | this image runs `dist/main.js`, whose root registers the module too |
| `infrastructure/docker/Dockerfile.runtime` | the same, with `chromium` added to the stage's existing `apk add --no-cache openssl` | it is the RELEASE lineage the artifact guard keeps level with the policy — the image that is actually deployed |
| `infrastructure/docker/Dockerfile.cms` | **deliberately unchanged** | its composition root does not register the module, so a browser there would be dead weight |
| `apps/api/.env.example` | a PHASE 8.4 block: `COMMERCIAL_PDF_BROWSER_PATH`, `COMMERCIAL_PDF_FONT_PATH`, `COMMERCIAL_PDF_TIMEOUT_MS`, `COMMERCIAL_SELLER_*`, `COMMERCIAL_DOCUMENT_VALIDITY_DAYS` | **these variables appeared in no configuration surface**, so an operator reading the deployment could not learn that a PDF needs a browser at all. Each is now documented with its default and its refusal mode |

Why `PUPPETEER_SKIP_DOWNLOAD=true` rather than letting Puppeteer install its own browser: that download
is a host-architecture Chrome build of roughly 170 MB, fetched from a third-party CDN at build time, in
an image that already has a browser from the distribution's repository. The flag removes both the size
and the build-time network dependency; the explicit `COMMERCIAL_PDF_BROWSER_PATH` makes the
deployment's choice visible in the image instead of implied by a list in a TypeScript file.

Why `--no-sandbox` is acceptable — and it is already passed by the renderer: Chromium's own sandbox
needs kernel capabilities these images do not grant, so the flag is a container requirement. What
compensates is **the renderer's network policy, not the flag**: JavaScript is disabled and every request
that is not a `data:` URI is aborted, so the browser cannot reach the cluster, MinIO or a cloud metadata
service however the template changes later. The comment in each Dockerfile says exactly that, so whoever
next considers loosening it sees the trade.

**Guard coverage for those edits:** `docker-artifact-guard.spec.ts` derives the expected Prisma-project
set from `runtime-datasources.ts`, and `architecture-boundaries.spec.ts` reads all three Dockerfiles.
Both were re-run **after** the edits and both pass (§21.7). The CMS omission is not an assumption: the
composition roots register the module in exactly two places (`app.module.ts` line 178,
`core-app.module.ts` line 112), which is what the architecture suite checks.

### 21.7 Everything re-run, with exit codes

All commands below ran in `apps/api` unless stated otherwise, after every edit in this section.

| Check | Command | Result |
|---|---|---|
| API type-check (includes the specs) | `node ../../node_modules/typescript/bin/tsc --noEmit -p tsconfig.json` | **exit 0**, stdout 0 bytes, stderr 0 bytes |
| API build | `node ../../node_modules/@nestjs/cli/bin/nest.js build` | **exit 0**, stderr 0 bytes |
| Web production build | `npm run build` (cwd `apps/web`, i.e. `next build`) | **exit 0** — "✓ Compiled successfully", and `.next/BUILD_ID` written |
| Web type-check | `npm run type-check` (cwd `apps/web`, i.e. `tsc --noEmit`) | **exit 0** |
| 8.4's domain suite | `jest --runInBand src/commercial-documents` | **7 suites passed, 1 skipped** (the opt-in live suite) — **132 passed, 13 skipped, 145 total**, exit 0 |
| 8.1–8.3 regression | `jest --runInBand src/pricing src/lead src/roi src/prisma-drift-guard.spec.ts src/docker-artifact-guard.spec.ts` | **16 suites / 274 tests passed**, exit 0 |
| Architecture and policy gates | `jest --runInBand src/architecture-boundaries.spec.ts src/runtime-policy.spec.ts src/prisma-drift-guard.spec.ts src/docker-artifact-guard.spec.ts` | **4 suites / 87 tests passed**, exit 0 |
| The live PDF + storage suite | `COMMERCIAL_PDF_E2E=1 … commercial-document.live-verify.spec.ts` | **exit 0**, 7 passed with the browser; **exit 0**, 6 passed with live MinIO |
| Lint on 8.4's own directory | `node ../../node_modules/eslint/bin/eslint.js src/commercial-documents/` | **exit 0** after the two pre-existing unused-symbol errors were removed (§21.8 finding 11) |
| Formatter, recorded rather than claimed | `prettier --check src/commercial-documents/` | **exit 1** — pre-existing and repo-wide (§21.8 finding 12); the two files added here pass it |

The final sequence was re-run **after** the last edit of this session (the two lint fixes), so the
numbers above and the state of the tree agree: `eslint` 0, `tsc --noEmit` 0, the domain suite 7 suites /
132 tests, the gates 4 suites / 87 tests. The raw captures are `logs/final-verification.result.txt`,
`logs/domain-suite.err.txt` and `logs/gates.err.txt`.

The suite counts moved as expected and they are stated rather than smoothed: the domain directory now
holds **8** suites — the original 6 (114 tests), the new HTTP suite (18 tests, always run) and the
opt-in live suite (13 tests, **skipped** unless its two environment variables are set). A green `jest`
run therefore reads "7 passed, 1 skipped", and the 13 skipped tests are named in §21.2–§21.5 with the
commands that un-skip them.

**Pre-existing HR failures were not touched and are not claimed here.** This session ran no suite
outside the four commands above; in particular no HR, messaging, commerce or correspondence suite was
executed, and none of this phase's edits touched those modules.
### 21.8 Findings — what this session changed, and what it found

Every finding below was produced by running something, and each names its consequence.

1. **No Dockerfile installed a browser.** The API images could not satisfy their own renderer, so
   issuance would have answered `503 PDF_RENDERER_UNAVAILABLE` in every deployment. Fixed in three
   images, with the CMS image deliberately exempt (§21.6).
2. **The renderer's configuration existed in no configuration surface.** `COMMERCIAL_PDF_*` and
   `COMMERCIAL_SELLER_*` were documented only inside this report. Now in `.env.example`, with defaults
   and refusal modes (§21.6).
3. **The global guard order is a security-relevant fact, and it was observed failing.** Reversing
   `JwtAuthGuard` and `RolesGuard` in the test module turned every request — anonymous ones included —
   into a **403**, because `RolesGuard` ran before any principal existed. `app.module.ts` has the
   correct order; the HTTP suite now states, in a comment, why it must be that order (§21.4 finding 2).
4. **Invalid payloads answer 422, not 400.** `main.ts`'s `ValidationPipe` `exceptionFactory` raises
   `UnprocessableEntityException` with `VALIDATION_FAILED`. A later phase that expects 400 — or a client
   that switches on 400 — would be wrong about this API (§21.4 finding 1).
5. **`DOCUMENT_NOT_ISSUED` is a 409.** The domain classifies "no artifact yet" as a state conflict. The
   first draft of the HTTP suite asserted 404 and the repository's own table corrected it (§21.4
   finding 3).
6. **The `ToUnicode` reader was wrong, and the PDF was not.** The first version of the artifact check
   required four hex digits on both sides of a CMap entry and therefore reported **zero** Persian code
   points for a document whose CMaps plainly contained them: Chrome writes one-byte codespace ids
   (`<32> <0631>`). Fixed in the checker; the artifact was always correct. Recorded because "the test
   says zero" is exactly the kind of result that gets mistaken for a product defect.
7. **Pagination is not `ceil(content / page)`.** A 1,998 px layout printed on three pages, not two,
   because of the repeating table header and `break-inside: avoid`. The assertions now check the
   measured relationship instead of a constant, and both numbers are reported (§21.2.2).
8. **A minimal document is already 1.2 A4 pages.** The disclaimer, the tax statement, the named
   absences, the totals block, the notes and the assumptions list fill more than one page before a
   single line item is printed, so a two-line offer prints on two pages. A layout-tuning observation
   for a later phase, measured rather than guessed (§21.2.2).
9. **`adduser -u 1000` collides with the official image's `node` user.** The container probe failed
   with exit 1 until it used that user — which is also the identity `Dockerfile.runtime` runs the API
   as, so the probe is now a closer copy of the deployment (§21.3).
10. **A validity fixture drifts with the calendar.** The PATCH case's `validUntil` literal was refused
    as "longer than 365 days" because the service measures from the real clock. Computed now (§21.4).
11. **Two pre-existing lint errors in this phase's own files.** `eslint src/commercial-documents/`
    reported `toHttpException` imported and unused in `commercial-document.service.ts` (the controller
    owns that mapping now) and `AFTER_EXPIRY` declared and unused in
    `commercial-document.service.spec.ts`. Both were removed — a one-line change each, with `tsc`, the
    domain suite and the gates re-run afterwards — so the new specs do not land in a directory where
    `npm run lint` fails for reasons the next person has to investigate.
12. **Prettier is not a gate in this repository, and `prettier --check` fails repo-wide.**
    `src/pricing` (22 files), `src/lead` (6), `src/roi` (19) and `src/common` (22) all fail it, as does
    the rest of `src/commercial-documents`. The two files added by this session were run through
    `prettier --write` and now pass; the directory's other 18 files were left exactly as they were,
    because reformatting a phase's whole output is not a verification step and would bury the real diff.

### 21.9 What is STILL not verified, and what would verify it

Nothing below is claimed anywhere in this section, and every item names the missing access or
infrastructure rather than leaving it vague.

1. **No live deployment.** The running containers (`aria-erp-api:20261013`, `aria-erp-web`, nginx) are
   three phases stale (§1.5) and were **not** rebuilt or redeployed: this session built a probe image
   and one real API image, and both are local artifacts. A request against a running container would be
   needed to claim deployment verification, and no such request was made.
2. **The API was never booted from an image.** The container probe proves Chromium runs and prints in
   the runtime's base image; it does not prove `node dist/main.js` starts there with the module graph,
   Prisma clients and env validation. That is the next step after an image is built and run.
3. **The web app is built, not exercised.** `next build` exits 0 with no page, client or route for this
   phase — §13 remains untouched, and there is no frontend to verify.
4. **No production MinIO.** §21.5 used the dev stack. Bucket policies, credentials, TLS, retention and
   the browser-reachable `MINIO_PUBLIC_URL` signing path stay unverified here; note that the retrieval
   check **skips itself with a printed reason** when `MINIO_PUBLIC_URL` names a browser-facing origin,
   because SigV4 signs the Host header.
5. **Tenant isolation is asserted at the service, not at the bucket.** One service credential can read
   every object; the guarantees are the API's scope check and the key layout (§21.5).
6. **The template is verified in one language, with one font, at one page size.** No Jalali calendar
   rendering, no right-to-left LTR-mixed line (a Latin product code inside a Persian sentence), no
   200-line document, no non-A4 paper size.
7. **The renderer's behaviour under concurrency was not exercised live.** The queue (one page at a
   time) and the browser relaunch after a crash are asserted in the unit suite; the live suite renders
   sequentially.
8. **No accessibility or archival claim.** Whether the PDF is tagged, searchable as a whole or
   conformant to a PDF/A profile was not evaluated; what is checked is text encoding, pagination and
   the page box.
9. **`docker build` completion for the release lineage.** `Dockerfile.runtime` itself was not built in
   this session; `Dockerfile.core` was, and §21.9.1 records its outcome. A full build of the runtime
   lineage (with `npm ci` and `nest build` inside the container) remains the last packaging step.
#### 21.9.1 What the image build DID prove, and what it did not

`Dockerfile.core` was built end to end in this session — `npm ci`, `prisma generate` for every project,
`nest build`, the Prisma-client prune, and the Chromium install — with **exit 0**:

```powershell
docker build -f infrastructure/docker/Dockerfile.core -t aria-core:8.4.1 .   # exit 0
docker images aria-core:8.4.1        # aria-core:8.4.1   956MB
```

The container was then asked the questions the packaging requirement actually consists of, with a small
script mounted read-only rather than by trusting the build log:

| Question | Answer, from inside `aria-core:8.4.1` |
|---|---|
| Is a browser there? | `Chromium 149.0.7827.53 Alpine Linux`; `/usr/bin/chromium-browser -> ../lib/chromium/chromium-launcher.sh`; `COMMERCIAL_PDF_BROWSER_PATH=/usr/bin/chromium-browser` |
| Can the SHIPPED renderer find it? | `browserCandidatePaths(process.env)`, evaluated by `/app/apps/api/dist/commercial-documents/puppeteer-pdf-renderer.js` inside the image, returns `['/usr/bin/chromium-browser','/usr/bin/chromium-browser','/usr/bin/chromium','/usr/bin/google-chrome']` — and the **first existing candidate is `/usr/bin/chromium-browser`** |
| Is the Persian font in the image? | `/app/node_modules/@fontsource-variable/vazirmatn/files/vazirmatn-arabic-wght-normal.woff2`, 46,308 bytes; and the SHIPPED `pdfFontCandidatePaths` resolves its first candidate to `../../node_modules/@fontsource-variable/vazirmatn/files/vazirmatn-arabic-wght-normal.woff2` |
| Is the module's code in the image? | `dist/commercial-documents/` carries the controller, constants, errors, lifecycle, template and service outputs |
| Is the runtime dependency present? | `require.resolve('puppeteer')` → `/app/node_modules/puppeteer/lib/puppeteer/puppeteer.js` (and `minio` likewise) |

Two details from that check belong in the record:

- **`Dockerfile.core` runs as root** (`uid=0(root)`): the core lineage has no `USER` line, unlike
  `Dockerfile.runtime`, which runs as `node`. That is pre-existing and was not changed in a phase about
  PDF rendering, but "the browser process runs as root" is a fact an operator should know.
- **The check script itself failed its first two runs, for instructive reasons**: `set -e` broke on CRLF
  line endings (`set: illegal option -`), and after converting the file PowerShell's `-Encoding utf8`
  added a BOM that busybox read as part of the shebang (`ï»¿#!/bin/sh: not found`). Neither affected the
  answers — `sh /check.sh` ignores the shebang line — but both look like image problems when they are
  script problems.

**What the build did NOT prove:** the image was **not deployed and not booted**, so
`node dist/core-main.js` starting inside it — with the module graph, the Prisma clients and the
environment validation — remains unverified, which is item 2 of §21.9 and still open.
`Dockerfile.backend` and `Dockerfile.runtime` were not built in this session either; they carry the same
three lines as `Dockerfile.core`, and the artifact and architecture gates read all three, but "the same
change, not built" is what the record says.

**Overall, after 8.4.1:** the code is verified end to end on a workstation and inside the runtime's base
image; the packaging gap that would have disabled issuance in any deployment is closed in three
images and verified in one of them; the API image builds; and the remaining work is the frontend (§13)
and a deployment (§21.9), not the domain, the artifact or the surface.
### 21.10 Where the raw evidence is

The numbers in §21.2–§21.9 are quoted from these files, kept beside the artifacts they describe so a
reader can check them instead of taking this report's word:

```
apps/api/.tmp-pdf-verify/
  pro-forma-multipage.pdf              463,538 bytes   the 28-line document
  pro-forma-multipage.inlined.html      79,037 bytes   the same page, with the font inlined
  pro-forma-multipage.html              17,152 bytes   the template's own HTML
  pro-forma-unconfigured-seller.pdf    406,824 bytes   the layout MinIO stored
  pro-forma-unconfigured-seller.inlined.html
  pro-forma-page-1.png                  57,400 bytes   794 x 1123
  pro-forma-all-pages.png              223,654 bytes   794 x 2041
  container-out/probe-container.pdf    316,961 bytes   printed by Chromium 155 in node:24-alpine
  logs/builds.result.txt                               tsc / nest / next exit codes
  logs/live-pdf.out.txt, live-pdf.err.txt              the live PDF run, raw
  logs/live-storage.out.txt, live-storage.err.txt      the live MinIO run, raw
  logs/http-controller.err.txt                         the 18 HTTP cases
  logs/domain-suite.err.txt                            the domain suite summary
  logs/gates.err.txt, regression-8.1-8.3.err.txt       the gates and the 8.1–8.3 regression
  logs/image-check.out.txt, image-check.err.txt        what the built image answered
  logs/image-check.sh, container-probe.Dockerfile      both scripts, so both checks can be re-run
```

Two notes on keeping them honest. **The `.pdf` files are not byte-stable across runs**: Chrome embeds a
document id and a timestamp, so a re-render produces a different SHA-256 for the same content (this
session saw three different hashes for one document). The hashes in §21.2 therefore identify *these*
files, which is part of why the files are kept. And **the PDFs contain fabricated demo data only** —
"شرکت نمونه" (sample company), `example.invalid`, `DEMO-000000`, `LEAD-DEMO-1` — because §21.2's fixtures
are deliberately not real customer, seller or tax information.

Everything else this session created outside those directories was scratch and has been removed: 51
files, including the probe script, the per-run logs and the build logs whose conclusions are quoted
above.

---

## 22. PHASE 8.4.1 — the one-paragraph version

The commercial-document backend was already verified as a DOMAIN. What was missing was proof at the two
boundaries where a deployment either works or does not, and both now have artifacts: a **three-page,
463,538-byte Persian PDF** printed by the real renderer from the real template, with the Vazirmatn subset
embedded and 81 distinct Persian code points in its text map, its layout inspected as a PNG, and the same
document printed again by **Chromium 155 inside a `node:24-alpine` build of the runtime image's base**;
and **18 HTTP requests** through the real guard chain, the real validation pipe and the real service,
including an issuance whose artifact hash is asserted from the renderer to the storage key to the columns
the transaction wrote. Doing that surfaced **ten findings**, three of which would have blocked or
confused a deployment: **no Dockerfile installed a browser** (so every image answered
`503 PDF_RENDERER_UNAVAILABLE` at issuance), **the renderer's configuration appeared in no configuration
surface**, and **the global guard order is load-bearing** — reversing `JwtAuthGuard` and `RolesGuard`
turns every anonymous request into a 403. Three images now carry Chromium, one of them was built and
verified end to end (`aria-core:8.4.1`, 956 MB, with the shipped code resolving Chromium at the path the
image sets), `tsc`, `nest build` and `next build` all exit 0, and the domain suite (**7 suites / 132
tests**), the gates (**4 / 87**) and the 8.1–8.3 regression (**16 / 274**) all pass. What remains is the
frontend (§13) and a **deployment** — no image was booted and no container was redeployed, which §21.9
states rather than leaving to be inferred.