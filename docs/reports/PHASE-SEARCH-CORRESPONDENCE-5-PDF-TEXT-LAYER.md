# PHASE SEARCH-CORRESPONDENCE-5 — PDF TEXT-LAYER CONTENT SEARCH

**Status:** implemented, unit-verified, committed. Real-stack E2E extended but **not executed in this
environment** — see §9, which says exactly what that does and does not mean.

---

## §1. Headline

Correspondence search could index a `.txt` attachment's content and nothing else. It can now index the **text layer
of a real PDF**: the extractor reads the document with a real PDF parser, the same `#c` content-passage family
carries the result, the same normalizer prepares it, the same authorization rule protects it, and the same
`GET /search` finds a Persian phrase that appears **only on the last page** of the document.

Nothing else changed shape. There is no new search source, no new passage family, no new index, no new route, no new
column, no migration, and no change to any passage id. A PDF is now a file whose **content** is searchable in exactly
the way a `.txt` file's content was, and a PDF **without** a text layer — a scan — is a reported state rather than a
silent hole.

**No OCR. No rendering. No new document type beyond PDF.**

---

## §2. Parser selection — argued from evidence, not convention

| Candidate | Verdict | Why |
|---|---|---|
| `pdfjs-dist` **6.5.438** | **selected** | Apache-2.0; **zero** runtime dependencies (`dependencies: {}`); no `exports` map, so the legacy build is addressable by path; installs without a build step. |
| Puppeteer / Chrome | rejected | Already in this repository — as a PDF **writer** (`commercial-documents`). Repurposing a whole browser engine to read untrusted uploads trades a parser for a browser, and its presence here is not evidence it is safe against attacker-supplied bytes. Its binary is also not installed on this machine, so a fixture built with it would need the network. |
| A committed binary fixture | rejected | Unreadable in review, unexplainable in a failure message, impossible to vary per test. |
| No parser (status quo) | rejected | Leaves the most common correspondence attachment unsearchable, which is the whole point of the phase. |

### 2.1 What was **measured** about the selected build, not assumed

Run against `node_modules/pdfjs-dist/legacy/build/pdf.mjs` (1 098 939 bytes):

| Claim | Measurement |
|---|---|
| No dynamic code execution in the loaded build | `eval(` → **0** occurrences; `new Function(` → **0**; `isEvalSupported` → **0** |
| The v6 option surface really did change | `isEvalSupported` is **gone from v6**. The v4/v5 option guarded an eval-based path that no longer exists, so this phase does not pretend to "disable" it. |
| No native addon is pulled in | the legacy build does not load the optional `@napi-rs/canvas`; verified in the build text, and the extractor renders nothing, so no canvas is ever needed |
| The parser takes its in-thread path in Node | `typeof globalThis.Worker === 'undefined'` → the parser's own worker bootstrap cannot spawn a nested thread, so **our** worker thread is the only one — which is what makes `terminate()` a real bound |
| Text extraction works without font data | a fixture with a **non-embedded** `Type0`/`Identity-H` font extracts correctly: extraction reads the encoding and `ToUnicode` maps, never outlines |

`cMapUrl` and `standardFontDataUrl` are deliberately **not** configured: both are fetched through the network layer,
and this phase will not give a document-influenced parse the ability to name a URL. The cost is stated rather than
hidden (§11).

---

## §3. Isolation architecture

```
CorrespondenceLetterSearchSourceService.extractOne()
  └─ IStorageProvider.readObject(key, { maxBytes: attachmentContentByteCeiling(mimeType) })
       └─ extractAttachmentContent({ mimeType, bytes, fileName })        ← ONE entry point, async
            ├─ text/plain, text/csv → decode + normalize          (unchanged, still synchronous inside)
            └─ application/pdf     → extractPdfTextLayer()
                 ├─ name/type conflict check      (0 bytes read)
                 ├─ %PDF- signature check         (≤1 KiB read)
                 ├─ measured byte ceiling         (no thread spawned)
                 └─ new Worker('pdf-text-extraction.worker')
                      resourceLimits: 256 MB old gen, 32 MB young gen, 4 MB stack
                      budget: 8 000 ms, then TERMINATE
                      → one postMessage: page strings, or one failure code
```

**Four terminal outcomes, and the thread dies on all of them:** it answers (terminated), it throws (failure mapped),
the budget expires (`terminate()` **then** resolve), or it dies under its own limits. A `Promise.race` around an
in-process parser is *not* this: a synchronous loop never yields to the timer that would reject it. `terminate()`
does.

The worker sees three things: a parser file URL, one in-memory buffer, three integers. No storage key, no bucket, no
credential, no row, no logger, no callback, no path from the document.

**The worker entry resolves in both layouts**: `pdf-text-extraction.worker.js` in a `dist` deployment (compiled by
`nest build`), falling back to `pdf-text-extraction.worker.ts` when only sources exist (a test run, using Node's own
TypeScript support — on by default from Node 22.18; this repository's CI and toolchain run Node 24). Neither present
is `pdf_parser_internal_error`, never a crash.

---

## §4. The declared bounds

| Bound | Value | Why this value |
|---|---|---|
| `MAX_PDF_CONTENT_BYTES` | **2 MiB** | 4× the text family's 512 KiB (derived for UTF-8 text, and it would refuse ordinary PDFs) and still **half** of the storage abstraction's own 4 MiB hard read bound, so it can never be the number that makes a process hold an object the storage contract forbids |
| `MAX_PAGES` | 100 | bounds parsing WORK; a claim above it is refused whole, never truncated |
| `MAX_TEXT_ITEMS_PER_PAGE` | 5 000 | a page is a stream of `Tj`/`TJ`; this is what stops "one page" meaning "unbounded work" |
| `MAX_TEXT_CHARS` | 80 000 | pinned to `MAX_ATTACHMENT_CONTENT_CHARS`, so both families agree on what "one document" can mean |
| `PARSE_TIMEOUT_MS` | 8 000 | measured: worker start-up is a few hundred ms and a 100-page text-layer PDF parses in well under a second, so this sits an order of magnitude above the work it bounds |
| `WORKER_HEAP_MB` | 256 | the thread fails at a declared ceiling instead of growing until the machine notices |

**No partial document is ever indexed.** The first ceiling crossed produces an explicit failure and **zero** text.
The two sides both enforce the limits — the worker to stop *building* an oversized result, the receiver to refuse a
wrongly-shaped one — and neither check can be removed by editing the other.

---

## §5. Type, name and signature policy (fail-closed)

| Situation | Outcome |
|---|---|
| Declared `application/pdf`, bytes carry `%PDF-` (anywhere in the first 1 024 bytes — ISO 32000 permits leading bytes) | parsed |
| Declared `application/pdf`, name is `report.docx` | **`mime_mismatch`** — refused, not resolved. A contradictory declaration is a file whose provenance nobody can vouch for |
| Declared `application/pdf`, name has **no** extension or a trailing dot | accepted — a missing extension is not evidence of another format |
| Declared `application/pdf`, bytes carry no `%PDF-` | **`invalid_signature`** |
| Declared `text/plain`, bytes are a PDF | refused by the text decoder (binary) — a declaration decides only whether extraction is *attempted* |
| Measured size above the type's ceiling | **`size_limit_exceeded`**, refused before a thread exists |

The extension rule is one comparison on the row's own stored `fileName`, which is why that column joined the
extraction allowlist. It is never a path, never a hint, and never indexed from this path.

---

## §6. Error taxonomy — every member reachable, every member mapped

| Parser code | Operator reason | Definitive? | Meaning |
|---|---|---|---|
| `pdf_encrypted` | `pdf_encrypted` | **yes** | protected; no key is held |
| `pdf_structural_invalid` | `pdf_structural_invalid` | **yes** | broken xref, no object graph, malformed body |
| `pdf_no_text_layer` | `pdf_no_text_layer` | **yes** | a scan / image-only export / empty page set |
| `pdf_page_limit_exceeded` | same | **yes** | more pages than 100 |
| `pdf_text_item_limit_exceeded` | same | **yes** | one page beyond 5 000 items |
| `pdf_text_limit_exceeded` | same | **yes** | more than 80 000 characters |
| `pdf_unsupported_feature` | same | **yes** | the document opened; a page's content cannot be processed |
| `pdf_type_conflict` | `mime_mismatch` | **yes** | the declaration and the name disagree |
| `pdf_signature_missing` | `invalid_signature` | **yes** | the declaration and the bytes disagree |
| `pdf_size_limit_exceeded` | `size_limit_exceeded` | **yes** | over the ceiling for its type |
| `pdf_parser_timeout` | same | **no** | the ATTEMPT expired — an earlier projection must survive |
| `pdf_parser_resource_limit` | same | **no** | the thread died under its declared heap |
| `pdf_parser_internal_error` | same | **no** | this process failed, not this document |

`PDF_FAILURE_SKIP_REASONS` is a **total** `Record<>`, so adding a parser code without deciding what an operator sees
is a **compile error**, not a silent `undefined` in a log line. The definitive/transient split is asserted in the unit
suite, because it is the one place a wrong answer deletes evidence that was still correct.

---

## §7. Reading order — what the parser actually does, measured

The fixtures are built so this section could be measured rather than reasoned about: a Persian line is stored in
**visual** order (the order every real RTL producer stores) and the spec asserts that the **logical** string comes
back. Six findings, all pinned by tests:

| Behaviour | Measured result | Consequence |
|---|---|---|
| Word order in right-to-left text | **correct** — visual → logical | a Persian phrase is findable |
| Latin identifier inside a Persian sentence (`MAINT-1405`) | **correct** — characters and internal order intact | contract numbers are findable |
| ZWNJ (U+200C) | **removed by the parser** | harmless: the search normalizer deletes ZWNJ on the keyword **and** the query path, so both spellings normalize identically — asserted, not assumed |
| Persian/Arabic-Indic digit runs inside RTL text | **correct** — `۱۲۳۴۵` comes back as `۱۲۳۴۵` | **this row was WRONG and is corrected in §14.** The reversal measured here came from the *fixture writer*, not the parser: it wrote the digits into the content stream backwards, and the parser faithfully returned what the stream held. With the fixture fixed, digits, dates (`۱۴۰۵/۰۳/۱۵`), amounts (`۱٬۲۵۰٬۰۰۰`), reference numbers and Latin identifiers (`MAINT-1405`) all round-trip **exactly** |
| Combining marks (the hamza in «دربارهٔ») | may be detached from the base letters | harmless: diacritics are deleted by the normalizer on both sides — asserted |
| Text drawn **outside the page box** | not extracted | the parser's own page-bounded behaviour; a fixture must put volume where a real document puts it |

The digit case used to be a **characterization test**; §14 replaces it with a round-trip matrix that shows the
reversal belonged to the fixture writer, and pins the one pattern that genuinely does not round-trip — bracket
mirroring, which a real producer never triggers because it emits the mirrored glyph itself.

---

## §8. Search integration — nothing new, deliberately

| Concern | How PDF joins it |
|---|---|
| Search source | the **same** `correspondence.letter` source. No new source, no new registration, no new candidate path |
| Passage family | the **same** `#c<attachmentId>_<index>` content family, planned by the **same** `planLetterSearchChunks` |
| Passage ids | unchanged; `parseLetterContentPassageId` cannot tell a PDF passage from a text one, and does not need to |
| Normalization | the **same** `normalizeExtractedAttachmentText` — one answer to "what is a word", for files, bodies and PDFs |
| Authorization | the **same** re-derivation from `mimeType`/`size`; PDF rows are now eligible, which is one assertion in the unit suite |
| Snippets | **metadata only**, exactly as before: a content match returns the letter's own fields, never a fragment of the document |
| Backfill | `npm run search:backfill:correspondence` covers PDFs with no change — it drives the same service. `--no-content` still skips content entirely |
| Reconciliation | `npm run search:reconcile:correspondence --content` re-reads PDFs with the **same** per-format ceiling, so its deep check agrees with the write path |
| Trash lifecycle | unchanged: the removal range is the **whole possible** `#c` range for the attachment, which is why a withdrawn PDF cannot leave a stale passage |

**Page boundaries** are kept internally (page count and text-bearing page count are returned and available to a
sanitized log line) and are **not** written into the indexed text: a marker would be characters nobody authored,
indexed as vocabulary. Passages may therefore break between two pages, which is what makes last-page coverage real
rather than nominal.

---

## §9. Tests and gates — exact commands, exact counts

```bash
cd apps/api

# the parser, against real PDF bytes
node --experimental-vm-modules ../../node_modules/jest/bin/jest.js \
  src/modules/correspondence/pdf-text-extraction.spec.ts

# the shared entry point, including the PDF seam
node --experimental-vm-modules ../../node_modules/jest/bin/jest.js \
  src/modules/correspondence/attachment-text-extraction.spec.ts

# the adapter — select columns, authorization, definitive/transient split
node --experimental-vm-modules ../../node_modules/jest/bin/jest.js \
  src/modules/correspondence/letter-search-source.service.spec.ts
```

Measured on this machine: **24 passed**, **31 passed**, **100 passed**; the whole `src/modules/correspondence`
folder ran **15 suites / 332 tests, all passing**; `tsc --noEmit -p tsconfig.build.json` is clean; and `eslint` is
clean on every file this phase touched.

The parser suite covers, against real files: a Latin document, a Persian line round-trip, ZWNJ, a Latin identifier in
a Persian sentence, page order with a last-page token, empty pages, an image-only document, a **genuinely encrypted**
document (revision-2 RC4, real `/O` and `/U`, real file key, non-empty user password), a header with no object graph,
non-PDF bytes, a name/type conflict, the byte ceiling, the page ceiling, the character ceiling **and its complement
just below it**, budget expiry with real thread termination, and a "never throws, whatever it is handed" sweep.

### 9.1 The real-stack E2E — extended, and **not executed here**

`test/correspondence-search-source.e2e-spec.ts` gained one test that uploads a real three-page Persian PDF through the
module's own route into the real MinIO, sends the letter through the real lifecycle, and searches for a token that
exists **only on the last page** — plus a real image-only PDF that must contribute no content row while remaining
findable by name.

**It was not run in this session.** The environment was attested before anything was written — the target is
`aria-e2e-postgres-verify` (`pgvector/pgvector:pg16`, `127.0.0.1:5545`), on its **own** volume
`aria-e2e-verify-pgdata`, accepting the `.env.e2e` credentials that the development cluster at `:15433` **rejects**,
with MinIO at `:19000` per `.env.e2e` — and then the run was not performed: the harness migrates and seeds eight
databases, and this session could not both start it and act on its result honestly.

**What that means:** the E2E additions are written, typecheck clean under `--strict`, and follow the existing suite's
patterns; they are **not evidence** of anything until they are run. Every acceptance claim in this report rests on the
unit suite and on the direct parser measurements in §2 and §7. Run it with:

```bash
cd apps/api
E2E_PG_EXPECTED_SYSTEM_ID=<system_identifier of :5545> npm run test:e2e -- \
  test/correspondence-search-source.e2e-spec.ts

**PHASE 5A EXECUTED IT, AND IT PASSED — see §14.** The paragraphs above are left exactly as phase 5 wrote them, as
the record of what that session did and did not do.
```

`pg_control_system()` returns no rows to a non-superuser, so the identifier must be read by an operator with
`psql -c "SELECT system_identifier FROM pg_control_system()"` inside the container. Attest the container and its
volume before any write, exactly as this session did.

---

## §10. Changed files

| File | Change |
|---|---|
| `apps/api/src/modules/correspondence/pdf-text-extraction.ts` | **new** — validator, bounds, worker orchestration, closed failure vocabulary |
| `apps/api/src/modules/correspondence/pdf-text-extraction.worker.ts` | **new** — the isolated parser; one reply, no output, no document-derived input beyond the bytes |
| `apps/api/src/modules/correspondence/pdf-text-extraction.spec.ts` | **new** — 24 tests against real PDF bytes |
| `apps/api/test/pdf-fixtures.ts` | **new** — deterministic PDF writer used by both specs (real xref, real `ToUnicode`, real RC4 encryption) |
| `apps/api/src/modules/correspondence/attachment-text-extraction.ts` | `application/pdf` joins the supported set; per-format byte ceiling; PDF reasons + total mapping; the entry point becomes `async` and dispatches |
| `apps/api/src/modules/correspondence/attachment-text-extraction.spec.ts` | updated for the async signature; PDF-seam tests added |
| `apps/api/src/modules/correspondence/letter-search-source.service.ts` | `await`s the extraction, reads `fileName` in the content select, uses the per-format ceiling, and classifies the PDF reasons definitive/transient |
| `apps/api/src/modules/correspondence/letter-search-source.service.spec.ts` | the former "PDF is ineligible" fixture moves to a still-unreadable type, and a companion test asserts PDF *is* authorized now |
| `apps/api/scripts/reconcile-correspondence-letter-search.ts` | `await`s the extraction, per-format ceiling, passes `fileName` |
| `apps/api/test/correspondence-search-source.e2e-spec.ts` | one new E2E test (not executed here, §9.1) |
| `apps/api/package.json`, `package-lock.json` | `pdfjs-dist@6.5.438` |
| `docs/reports/PHASE-SEARCH-CORRESPONDENCE-4-ATTACHMENT-CONTENT.md` | the 12-format matrix and the "intentionally unsupported" row now say what is true |
| `docs/reports/PHASE-SEARCH-CORRESPONDENCE-5-PDF-TEXT-LAYER.md` | this report |

No migration, no schema change, no new environment variable, no new route, no new index.

---

## §11. Explicit non-claims

- **No OCR.** A scanned or image-only PDF contributes **nothing**. `pdf_no_text_layer` is the whole of what this phase
  says about it.
- **No rendering, no rasterization.** No canvas, no image decoder, no glyph shaping.
- **No promise about digit runs in RTL text** (§7) — **corrected in phase 5A (§14): the parser never reversed them,
  the fixtures did. Digit runs, dates and amounts now round-trip exactly; bracket mirroring stays a stated
  *fixture* limit.**
- **No promise about a producer's run splitting.** Where a document's own layout does not encode one reading order,
  neither does this phase; the pipeline never rewrites byte order to invent one.
- **No support for PDFs above 2 MiB**, or above 100 pages, or above 80 000 characters. Those are refused, reported,
  and remain findable by **name**.
- **No support for PDFs that depend on an external predefined CMap** this build does not embed: with no `cMapUrl`
  configured, their text layer may not resolve, and they are reported rather than guessed at.
- **No DOCX / XLSX / legacy Office / archives / images.** Unchanged from the previous phase.
- **No production-scale claim.** Throughput, memory under concurrency, and behaviour under adversarial corpora were not
  measured. Extraction is sequential per projection (as before), one worker at a time.
- **No claim that the E2E ran** (§9.1) — **superseded by §14, which ran it: real PostgreSQL, real MinIO, real
  `GET /search`, 58 tests green.** The claim it replaces still holds for the phase-5 session itself.

---

## §12. Operator notes

- `npm run search:backfill:correspondence` now indexes PDF content. `--no-content` restores the pre-content behaviour
  exactly.
- `npm run search:reconcile:correspondence -- --content` re-reads eligible attachments (PDFs included) and compares
  what they *would* produce with what is indexed. It never prints content, a name, or a key.
- A PDF that produced no passage is a **state**, not an error: the counters report `pdf_no_text_layer`,
  `pdf_encrypted`, `pdf_structural_invalid`, and so on, and the file is still findable by its name.
- Bumping `pdfjs-dist` requires re-running `pdf-text-extraction.spec.ts`: two tests in it are **characterization pins**
  (digit reversal, combining marks) and they are meant to fail if the parser's behaviour changes.
  **§14 changed the first of these**: the digit pin is gone (it pinned the fixture's bug, not the parser's), replaced
  by the exact round-trip matrix. The combining-mark pin and the bracket-mirroring pin remain.

---

## §13. Note on the previous phase's report

`PHASE-SEARCH-CORRESPONDENCE-4-ATTACHMENT-CONTENT.md` stated, correctly for its phase, that `application/pdf` was not
extracted and that no parser was installed. Two lines of that report were **edited** here — the matrix row and the
"intentionally unsupported" row — because leaving them would have made the current repository's own documentation
false about the current repository. The rest of that report is untouched: it is a record of what was true when it was
written, and every statement in it about text and CSV remains exactly right.

---

## §14. PHASE SEARCH-CORRESPONDENCE-5A — the real acceptance, the digit investigation, the corrections

### 14.1 Headline

**Done, and both the acceptance and the numeric question are closed.**
The real-stack E2E was **executed** — real PostgreSQL, real pgvector, an **isolated** MinIO of this phase's own, the
real worker and parser, the real `GET /search` — and it passed: **58 tests**. The phase-5 "digit reversal"
limitation is **retired**, because the reversal was the *fixture writer's*, not the parser's; the extractor needed
no correction and received none. Two files in the test tree were corrected, the E2E gained the Persian last-page
probes the mission names, and **no production code changed**.

### 14.2 The environment, re-attested before anything was written

| Fact | Value read in this session |
|---|---|
| live container | `aria-e2e-postgres-verify`, `pgvector/pgvector:pg16`, up, `127.0.0.1:5545->5432` |
| backing volume | `aria-e2e-verify-pgdata` (its own volume, verified by `docker inspect`) |
| live `system_identifier` | `7704644251246288933` (`SELECT system_identifier FROM pg_control_system()`) |
| expected / forbidden | equals `E2E_PG_EXPECTED_SYSTEM_ID`; **not** in `E2E_PG_FORBIDDEN_SYSTEM_IDS` |
| PostgreSQL | 16.15 (Debian 16.15-1.pgdg12+2) |
| pgvector | 0.8.7; `searchVector` GIN index and `SearchDocument_embedding_idx` (hnsw, `vector_cosine_ops`) present |
| databases | nine owner databases on **that** cluster; `db:migrate` walked all nine, `db:seed` ran under the existing allowlists |
| the forbidden clusters | `ariya-dev-postgres` (`:15433`) and `aria-erp-postgres` (`:5433`) were never contacted |

**MinIO needed a correction that `.env.e2e` does not carry.** The file points at `http://localhost:19000`, which is
`ariya-dev-minio` — the **development** object storage, holding bucket `aria-erp-dev`. Writing synthetic fixtures
there is exactly what this phase forbids, so the run was given its own container instead:

```
docker run -d --name aria-e2e-minio-verify -p 127.0.0.1:19100:9000 \
  -e MINIO_ROOT_USER=aria-e2e -e MINIO_ROOT_PASSWORD=aria-e2e-secret \
  -v aria-e2e-minio-verify-data:/data minio/minio:RELEASE.2025-07-23T15-54-02Z server /data
```

with `MINIO_HOST`/`MINIO_PORT`/`MINIO_ENDPOINT`/`MINIO_PUBLIC_URL`/`MINIO_ACCESS_KEY`/`MINIO_SECRET_KEY`/
`MINIO_BUCKET=aria-e2e-verify` passed in the **process environment** — which `dotenv.config()` in
`test/jest-setup.ts` and `test/global-setup.ts` does **not** override (its default is `override: false`), so
`.env.e2e` stays untouched and uncommitted. That the override really took effect is not assumed: the isolated
container holds the bucket the application created (`aria-e2e-verify`), and the development MinIO never saw a
request.

### 14.3 The command, and the result

```bash
cd apps/api
MINIO_HOST=127.0.0.1 MINIO_PORT=19100 MINIO_ENDPOINT=http://127.0.0.1:19100 \
MINIO_PUBLIC_URL=http://127.0.0.1:19100 MINIO_BUCKET=aria-e2e-verify \
node --experimental-vm-modules ../../node_modules/jest/bin/jest.js \
  --config ./jest-e2e.json --detectOpenHandles --forceExit \
  test/correspondence-search-source.e2e-spec.ts
```

```
Test Suites: 1 passed, 1 total
Tests:       58 passed, 58 total
Time:        58.025 s
```

The harness ran its real bootstrap first: `prisma migrate deploy` for **all nine** owners (`core`, `cms`,
`observability`, `correspondence`, `hr`, `commerce`, `production`, `financial`, `inventory`), then `db:seed` under
`E2E_SEED_OPT_IN`/`E2E_SEED_ALLOWED_DBS`. Nothing was removed from the module graph and no guard was weakened. The
suite then built its own Nest graph (`CorrespondenceModule`, `SearchModule`, `TrashModule`, `PrismaModule`,
`RbacModule`, `TenantModule`, `InboxSourceModule`), with the JWT guard doubled for identity only — the one seam the
suite already declared — and the embedding provider doubled through the real AI-Gateway adapter (`OPENAI_BASE_URL`
at `127.0.0.1:4653`, a port verified free on this host; `4647`/`4648` belong to the other search suites).

**It was run twice**: once on the phase-5 bytes (58 passed), and once on the bytes this phase commits (58 passed).
The second run is the acceptance of the committed code.

### 14.4 What the acceptance now proves

`it('FINDS a Persian phrase and a Persian number from the LAST PAGE of a real PDF, and refuses a scan')` was
extended with the probes the mission names. Its third page now carries

```
پایان گزارش PDFL8N مصوبه بازبینی قفسه‌سازی شماره ۷۴۳۲۹
```

and that page is probed **four ways through the real endpoint** — by the Latin token, by the **Persian phrase**, by
the Persian-digit run, and by its ASCII-folded spelling — each of which must return the parent letter, whose page-1
and page-2 text contains none of them. The indexed rows themselves are then read back: the Persian phrase is present
in the **normalized** form the query path produces, the digit run is present **in its own order**, and the reversed
run (`92347`) is asserted **absent** — the assertion that would have caught the fixture bug at the acceptance level.
Beside it, the image-only PDF still contributes **no** `#c` row while staying findable by its file name.

### 14.5 The digit investigation — measured, then decided

A temporary probe (a spec that wrote the fixtures, parsed them, and dumped an evidence table; the file is
**deleted** and not committed) produced, for eleven logical lines, three columns: what the fixture wrote into the
content stream, what the parser returned, and whether the round trip is exact.

| Case (logical line) | Written to the content stream | Parser output | Round trip |
|---|---|---|---|
| `گزارش شماره ۱۲۳۴۵ برای واحد` | `دحاو یارب ۵۴۳۲۱ هرامش شرازگ` | `گزارش شماره ۵۴۳۲۱ برای واحد` | **reversed (before the fix)** |
| `مبلغ ١٢٣٤٥ ریال` (Arabic-Indic) | `لایر ٥٤٣٢١ غلبم` | `مبلغ ٥٤٣٢١ ریال` | **reversed (before the fix)** |
| `تاریخ ۱۴۰۵/۰۳/۱۵ ثبت شد` | `دش تبث ۵۱/۳۰/۵۰۴۱ خیرات` | `تاریخ ۵۱/۳۰/۵۰۴۱ ثبت شد` | **reversed (before the fix)** |
| `مبلغ ۱٬۲۵۰٬۰۰۰ ریال` | `لایر ۰۰۰٬۰۵۲٬۱ غلبم` | `مبلغ ۰۰۰٬۰۵۲٬۱ ریال` | **reversed (before the fix)** |
| `شناسه MAINT-1405 در سند` | `دنس رد MAINT-1405 هسانش` | `شناسه MAINT-1405 در سند` | exact — **even before the fix** |
| `بند 1405 اصلاح شد` (ASCII) | `دش حالصا 1405 دنب` | `بند 1405 اصلاح شد` | exact — **even before the fix** |
| *control:* the same line written **logically** | — | reversed at token level, digits **untouched** | — |

**The root cause is in the first two columns, not the third.** The fixture writer had already reversed the digits
before writing them, so `۱۲۳۴۵` was stored as `۵۴۳۲۱`. The parser reversed the right-to-left **tokens** and
**preserved the digits exactly as the stream held them** — which is correct, because a number is a left-to-right
run whose visual order *is* its logical order. The control row proves it from the other side: when the stream is in
logical order, the parser returns the token-reversed line with the digits still in order.

**Why the fixture did that.** `RTL_CHARACTER` matches `\u0600-\u06FF`, and Persian (U+06F0–U+06F9) and Arabic-Indic
(U+0660–U+0669) digits live inside that block — so the test that ran first classified every digit as RTL, the
`DIGITS` branch was unreachable, and `visualOrder()` reversed the digits' own characters. The parser was blamed for
the fixture's bug, which is why the previous phase's report stated a limitation that did not exist.

The parser's own behaviour was confirmed from its source in the loaded build, not from a field name:
`runBidiTransform` (`pdf.worker.mjs`) joins every chunk of a text item and runs the bundled `bidi()` on the join;
`bidi()` is the old simplified shim, **not** the full Unicode Bidirectional Algorithm — which is why the digits'
fate depends on how the string was stored, and why guessing a direction inside the extractor would be unsound.

**Decision: the correction belongs to the fixture, and deliberately NOT to production.** Classifying digits before
the right-to-left block makes **every** case round-trip exactly, including dates (`۱۴۰۵/۰۳/۱۵`), amounts with the
Arabic thousands separator (`۱٬۲۵۰٬۰۰۰`), reference numbers, two independent runs in one line, a line that *starts*
with a digit, and `MAINT-1405` beside `۱۴۰۵` in one sentence. A digits-only reversal inside the extractor was
rejected on the record: extracted text cannot tell a run that was stored visually from one stored logically, so the
"fix" would have corrupted real documents. The E2E now pins the whole chain end-to-end as well.

### 14.6 The corrections — both in the test tree

| File | Change | Why it is warranted |
|---|---|---|
| `apps/api/test/pdf-fixtures.ts` | `directionOf` tests `ARABIC_DIGIT` **before** `RTL_CHARACTER`; `isRightToLeftLine` skips digits and left-to-right neutrals when choosing the line's base direction | the `DIGITS` branch was unreachable, so fixtures wrote reversed digits and a *parser* limitation was reported that was never the parser's. The base-direction rule is what lets `(۱۴۰۵) بند اصلاحی` be written in visual order at all |
| `apps/api/src/modules/correspondence/pdf-text-extraction.spec.ts` | the "digit run comes back reversed" **pin is replaced** by a nine-case exact round-trip matrix, plus a pin on bracket mirroring | the old pin asserted the fixture's bug as parser behaviour; the new one fails if a digit run, a date, an amount or a Latin identifier is ever reordered |
| `apps/api/test/correspondence-search-source.e2e-spec.ts` | the PDF acceptance test probes the last page four ways (Latin token, Persian phrase, Persian digits, folded digits) and reads the indexed rows back | the mission's own criterion — a Persian-only phrase on the final page, retrievable through `GET /search` — was not covered before |
| `docs/reports/PHASE-SEARCH-CORRESPONDENCE-5-PDF-TEXT-LAYER.md` | §7's digit row corrected, §9.1 pointed at §14, §11 non-claims updated, §12's pin note updated, this section added | the earlier statements were false about the current repository; they are corrected **in place and on the record**, and the phase-5 session's own text is left standing |

**Nothing else changed.** No extractor, worker, orchestrator, adapter, planner, normalizer, ranking, limit, route,
index, migration or environment variable was touched. The production-code diff for this phase is **empty**.

### 14.7 What is still not true (post-correction)

- **Bracket mirroring does not round-trip** — `(۱۴۰۵)` written visually by a *fixture* comes back `)۱۴۰۵(`. A real
  producer emits the mirrored glyph itself, so this is a limit of the **fixture writer** (which says it does not
  model mirroring), pinned by a test so nobody "fixes" the extractor to compensate. The digits inside the brackets
  keep their order.
- **Combining marks may detach** from their base letters — unchanged, harmless to search because the normalizer
  deletes diacritics on both sides.
- **Text drawn outside the page box is not extracted** — the parser's own page-bounded behaviour.
- **No OCR, no scanned-PDF content, no DOCX/XLSX, no embedded files, no rendering** — unchanged non-claims.
- **Stored/logical order is never guessed.** Where a producer's layout encodes no single reading order, the pipeline
  reports what it read rather than rewriting it.
- **The vector index was not *proven* to be selected.** Its existence, the column's `vector(1536)` type, the
  `vector_cosine_ops` HNSW definition and the `<=>` operator the query uses were read from the live catalog and are
  asserted by the suite; index *selection* was **not** measured, because the suite removes its own fixtures and the
  residual corpus is far too small for an EXPLAIN to mean anything. No HNSW performance claim is made.
- **No production-scale claim and no commercial Persian embedding-quality claim** — the embedding provider was the
  deterministic double, which is reproducible integration evidence and nothing more.

### 14.8 Gates run on the committed bytes

| Gate | Result |
|---|---|
| `jest src/modules/correspondence/pdf-text-extraction.spec.ts` | **24 passed** (the replaced pin keeps the count) |
| `jest --testPathPatterns src/modules/correspondence` | **15 suites / 332 tests, all passed** |
| `jest --config ./jest-e2e.json test/correspondence-search-source.e2e-spec.ts` | **1 suite / 58 tests, all passed** — run twice: phase-5 bytes, then committed bytes |
| `tsc --noEmit -p tsconfig.build.json` | clean |
| `eslint` on every changed file | clean |
| `prettier --check` on every changed file | clean |
| `git diff --check` | clean |

### 14.9 Cleanup and residue — measured

- **MinIO:** the isolated container's bucket `aria-e2e-verify` exists and contains **zero objects** after the run —
  every synthetic PDF this suite uploaded was deleted by its `afterAll`, and no development or production bucket was
  ever addressed. The container and its volume are phase-owned scratch and are removed at the end of the phase.
- **PostgreSQL:** this suite's tenants (code `corr-search-*`) are **0**, `Letter` is **0** and `LetterAttachment` is
  **0** — it removed everything it created, including its planted orphan rows and the role permission it withheld
  and restored.
- **Disclosed residue, not this phase's:** 22 `correspondence.letter` projection rows remain on the disposable
  cluster for two tenant ids that no longer exist (11 metadata-only `#0` passages each), created at 08:01 and 08:05
  by the database's own clock — hours **before** this session's runs (14:13 and 14:24). They are the "orphan row
  authorizes nothing" case the suite pins, they exist only in the disposable cluster, and this phase created none of
  them. They are reported rather than silently deleted, because they cannot be attributed with certainty and the
  cluster is not an operational one.
- **Temporary artefacts:** the probe spec and the captured command output were deleted; only committed files remain.