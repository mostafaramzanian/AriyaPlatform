# PHASE SEARCH-CORRESPONDENCE-8 — BOUNDED, SECURE XLSX CELL-TEXT EXTRACTION

**Status: COMPLETE** (with one explicitly unrun gate — the real-stack E2E — see §13).

| Item | Value |
| --- | --- |
| Baseline branch | `ui-redesign` |
| Baseline commit | `980f29c8e073acdaaeefc73c07bde881107a2a23` (PHASE SEARCH-CORRESPONDENCE-7 docs commit) |
| Phase commit | see §15 |
| Module | `apps/api/src/modules/correspondence` |
| Search source | `correspondence.letter` — UNCHANGED key, route, weight class, entitlement declaration |
| New passage family | **NONE.** XLSX text joins the existing `#c` attachment-content family |
| New dependency | **NONE.** Reuses `saxes` and `node:zlib` through the audited DOCX package engine |
| Formats read | `.xlsx` only — `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet` |

---

## 1. Executive summary

The previous seven phases made a Correspondence letter findable by its metadata, its body, its attachment FILE NAMES and the
extracted text of TXT, CSV, PDF and DOCX attachments. A spreadsheet was the last accepted upload type that the pipeline
could store, project a name passage for, and then answer nothing about: `application/vnd.openxmlformats-officedocument.
spreadsheetml.sheet` was on the route's allowlist, and `attachmentContentEligibility` refused it as `unsupported_format`.

This phase adds the reader. It does not add a search source, a passage family, a projection, a table, a column, a route or
a dependency. It adds:

* a **contract** (`xlsx-extraction-contract.ts`) — one MIME type, two limit records, a closed 25-code failure vocabulary,
  and the result union;
* a **reader** (`xlsx-ooxml-workbook.ts`) that runs inside the existing worker model and walks a workbook through the
  already-audited ZIP/OPC and XML engine of `docx-ooxml-package.ts`;
* a **worker** (`xlsx-text-extraction.worker.ts`) that is the only thread allowed to inflate or parse anything;
* an **entry point** (`xlsx-text-extraction.ts`) that performs the cheap checks, spawns the thread, enforces the
  wall-clock budget by TERMINATION, and re-validates the reply;
* **five lines of integration** in `attachment-text-extraction.ts` — a MIME set member, a byte ceiling, one dispatcher
  branch, one extraction function and one code→reason map — plus the XLSX reasons in the projection's
  definitive/transient split.

The acceptance sentence this phase must earn is the same one the PDF and DOCX phases earned: **a Persian phrase in the last
cell of the last visible sheet of a letter's spreadsheet attachment is findable through the real `GET /search`, and nothing
the reader is not allowed to read — a hidden tab, a chart part, a phonetic hint — is findable at all.**

---

## 2. Exact baseline

Recorded before the first edit:

* `git rev-parse HEAD` → `980f29c8e073acdaaeefc73c07bde881107a2a23`.
* `git status --short` scoped to every path this phase would touch → **clean** for all ten of them.
* The repository as a whole was, and remains, dirty with hundreds of modified and untracked paths from earlier phases.
  Nothing outside the ten paths in §15 was staged, reverted or written by this phase.

The extraction pipeline as this phase found it, read end to end before any code was written:

| Component | File | What it decided, and what this phase inherited |
| --- | --- | --- |
| Shared entry point | `attachment-text-extraction.ts` | the accepted MIME set, the per-format byte ceiling, the ONE normalizer, and the code→operator-reason maps |
| MIME policy | the same file, `attachmentContentEligibility` | one function answers both "may this be attempted" and "is this still eligible at authorization time" |
| DOCX contract | `docx-extraction-contract.ts` | the shape this phase copies deliberately: dependency-free, closed vocabulary, every ceiling declared |
| ZIP/OPC + XML engine | `docx-ooxml-package.ts` | `readZipDirectory`, `readZipEntry`, `walkXml`, `readContentTypes`, `readRelationships`, `isAcceptablePartName` |
| DOCX reader | `docx-wordprocessingml.ts` | the `' | '` cell separator and the "stored lexical value, never a computed one" rule |
| Worker model | `docx-text-extraction.ts` / `.worker.ts` | `resourceLimits`, terminate-before-resolve on budget expiry, reply re-validation, `require` + `ts-node` dual layout |
| Passage family | `letter-search-passages.ts` | `MAX_ATTACHMENT_CONTENT_CHUNKS = 40`, `LETTER_SEARCH_CHUNK_CHARS = 2000` — no per-format branch exists |
| Projection | `letter-search-source.service.ts` | `DEFINITIVE_EXTRACTION_FAILURES`, the set that decides whether an existing projection is withdrawn |
| Reconciler | `scripts/reconcile-correspondence-letter-search.ts` | the deep content check, its per-format ceiling and its `fileName`/`mimeType`/`size` selection |

**Confirmed absent:** any XLSX handling, and any spreadsheet library. `apps/api/package.json` declares `exceljs` (a
WRITER, used to produce documents) and no spreadsheet reader at all.

---

## 3. Architecture decisions

### 3.1 One contract module, with no imports at all

`xlsx-extraction-contract.ts` imports nothing, for the reason `docx-extraction-contract.ts` states: the worker must be able
to load the vocabulary and the ceilings **without** loading the entry point, which pulls in `node:worker_threads`, the spawn
machinery and the worker's path resolution. A dependency-free module is what makes the isolation boundary cheap.

The consequence is stated where it bites: `MAX_TEXT_CHARS` is **restated** rather than imported from
`MAX_ATTACHMENT_CONTENT_CHARS`, and `xlsx-text-extraction.spec.ts` asserts the equality — a copy that could drift silently
is a copy that would one day claim coverage it did not have.

### 3.2 Genuinely format-neutral code is reused; format-specific code is not

THE REUSED PARTS — a ZIP record does not know which format it carries, and a second ZIP reader in one repository would be
two policies that could disagree about the same hostile bytes:

* `readZipDirectory` — end-of-central-directory discovery, entry-count ceiling, duplicate/traversal name refusal, declared
  size and compression-ratio checks, ZIP64 and encryption refusal;
* `readZipEntry` — local-header cross-check, per-entry allowance, CRC-32 verification of the inflated bytes;
* `walkXml` — one hardened `saxes` walk that refuses a DTD, an entity, a CDATA section, a UTF-16 BOM and any unbalanced tag;
* `readContentTypes`, `readRelationships`, `isAcceptablePartName`, `hasOleSignature`, `hasZipSignature`.

THE NOT-REUSED PARTS — these are decisions about WordprocessingML, and copying them would be a wrong answer with a familiar
name: the single-main-part content type, the one `officeDocument` relationship, the paragraph/table model, and the
"hidden run / deleted revision / comment" policy. A spreadsheet has a *list* of sheets resolved through a *second*
relationship file, a shared-string indirection, and a cell type table; none of that has a DOCX counterpart.

### 3.3 One failure translation, one recorded refinement

`walkXml` and its siblings speak `DocxExtractionFailure`. Every result crosses **one** mapping function on the way out
(`toXlsxFailure`), so the XLSX vocabulary stays closed and an operator never sees a `docx_` code in an XLSX counter. The map
is a `Record<DocxExtractionFailure, XlsxExtractionFailure>`, so a code added to the engine is a **compile error** here
rather than a silent `undefined`.

`docx_limit_exceeded` means two different things depending on where it was raised, and `toXmlFailure` separates them: from
`walkXml`, `readContentTypes` or `readRelationships` it can only come from a COUNT (elements or relationship declarations),
so it is a statement about a part's SHAPE → `xlsx_xml_complexity_exceeded`; from the ZIP layer it is the package's own
budgets → `xlsx_limit_exceeded`.

A handler that needs a *more specific* refusal than the engine can express records it in a local `refusal` variable and
returns the engine's single abort code. That is how `<externalReference>` becomes `xlsx_external_relationship` while the
engine only ever sees one generic abort signal. No string arithmetic anywhere.

### 3.4 The worker is the only thread that touches the bytes

`xlsx-text-extraction.ts` performs, in the order of their costs: a MIME comparison, the measured byte length, an eight-byte
container check — and only then `new Worker(entry, { workerData, resourceLimits })` with
`maxOldGenerationSizeMb: 256`, `maxYoungGenerationSizeMb: 32`, `stackSizeMb: 4`, `stdout`/`stderr` captured. The budget
TERMINATES the thread **before** resolving, which is the difference between a timeout and a queue of abandoned parser
threads. The reply is re-validated on this side: a text longer than the ceiling, a non-string field, a count that is not a
number, or a failure code outside the closed vocabulary each become `xlsx_parser_internal_error`.

`workerData` carries one byte buffer and fourteen integers. No storage key, no bucket, no credential, no database row, no
logger, no callback, no configuration object, no path from the workbook.

---

## 4. What is read, and what a cell says

### 4.1 The reading path, in the order of its refusals

1. **Size**, on the measured length. Nothing is read from an object this phase will never open.
2. **OLE**, before ZIP: a Compound File is a legacy `.xls` or an encrypted workbook, and calling it "not a ZIP" would send
   an operator looking for the wrong problem.
3. **ZIP signature**, then the **central directory** — the only part of a ZIP that can be judged without inflating.
4. **Macro, from the entry NAMES** — a `vbaProject.bin` is decisive on its own, before any XML is parsed.
5. `[Content_Types].xml`, then `_rels/.rels`, each inflated under the remaining budget and parsed with the engine's refusals.
   A package that *declares* a macro-enabled content type is refused here even if its project part is elsewhere.
6. **The workbook part**, resolved from the `officeDocument` relationship rather than assumed to be `xl/workbook.xml`, then
   its declared content type, then its bytes. Two `officeDocument` relationships are refused as ambiguous.
7. **The workbook's own relationships**, from the part name by the OPC rule (`xl/_rels/workbook.xml.rels`) — the file that
   says where every sheet and the shared-string table live.
8. **Each visible worksheet**, in workbook order, under the shared cell, text and byte budgets.

### 4.2 Which sheets are read

| Sheet kind | Outcome | Reason |
| --- | --- | --- |
| `worksheet`, visible | **read** | carries a cell grid |
| `worksheet`, `state="hidden"` / `"veryHidden"` | **counted, skipped** | a hidden tab is where a workbook keeps its scratch columns, lookup tables and drafts; indexing them would put values into Search the author did not send |
| `chartsheet`, `dialogsheet` | **counted, skipped** | neither carries a `<c>` grid; the data a chart plots lives in a worksheet this loop already reads |
| `macrosheet` | **refused** `xlsx_macro_enabled` | executable content, refused by policy rather than parsed |
| any other relationship type | **refused** `xlsx_relationship_invalid` | a sheet kind no reader can interpret |
| a sheet whose relationship is `TargetMode="External"` | **refused** `xlsx_external_relationship` | a file this phase cannot see is content it cannot index |
| `<externalReference>` in the workbook part | **refused** `xlsx_external_relationship` | the same reasoning, from the other direction |

`maxWorksheets` counts what is READ, not what is declared: forty hidden sheets and two visible ones is two worksheets of
work. Hidden COLUMNS and ROWS are read — those are folds in a visible sheet, not separate documents.

### 4.3 What a cell says — the closed type table

THE VALUE IS THE STORED LEXICAL FORM, NEVER A COMPUTED ONE:

| `t` | Text indexed | Why |
| --- | --- | --- |
| absent / `n` | the digits exactly as written (`1402`, `250000`, `1402.15`) | no locale, no date conversion, no reformatting — a serial stays the number the file stores, and the same bytes produce the same text on every machine |
| `s` | the shared-string item the index names | the only indirection in the format, and where a naive reader loses text |
| `inlineStr` | the cell's own `<is>` runs | — |
| `b` | `TRUE` / `FALSE` from `1` / `0` | a boolean rendered as its digits would be indistinguishable from a number |
| `str` | the **cached** string result of a formula | the formula is never evaluated: its cached result is what the file means, and evaluating would mean running attacker-supplied expressions |
| `d` | the ISO date literal, as written | — |
| `e` | **nothing** (`#REF!`, `#N/A`) | an error cell is not a cell this reader cannot read; the spreadsheet itself resolved it to an error, so there is no document text in it on any reading — and the empty cell keeps its POSITION so columns still line up |
| anything else | **refused** `xlsx_unsupported_feature` | a type never seen before is not guessed at |

THREE FURTHER TEXT POLICIES, each with a test:

* `<rPh>` (the phonetic / furigana-style hint a producer stores *alongside* a value) is **skipped**, and `<r>` runs are
  **concatenated in document order** — a mixed-format cell ("bold prefix — normal remainder") is one string;
* a LINE BREAK inside a cell becomes a space. The rendered text is one line per row, so a break in a value would otherwise
  forge a row boundary the file does not have, and a sheet name containing one could forge a whole phantom sheet header;
* an item longer than `MAX_CELL_TEXT_CHARS` is **refused, never truncated**: a truncated cell is a cell whose tail is
  unsearchable while the extraction still reports success.

### 4.4 The rendered text

One deterministic string, bounded as it is built:

```
<sheet name>
<row 1: cell | cell | cell>
<row 2: …>
<next visible sheet name>
…
```

* a sheet name on its own line — a value's meaning often depends on which tab it was on;
* cells joined by `' | '`, the SAME separator the DOCX table reader uses, so a reader comparing rows does not have to know
  which format the letter carried;
* an INTERIOR empty cell keeps its place; trailing empty cells and rows with no text at all produce no line;
* a sheet with no rows produces no line, not even its name.

Cells are taken in DOCUMENT ORDER, with no sorting on the `r` references: a conforming producer writes them row by row and
column by column, so document order IS reading order and it is the only order reproducible from the bytes alone.

---

## 5. The bounds, and where each number comes from

| Constant | Value | Derived from |
| --- | --- | --- |
| `MAX_XLSX_CONTENT_BYTES` | 3 MiB | under `MAX_OBJECT_READ_BYTES` (4 MiB), the storage abstraction's hard bound on one server-side read; the character ceiling implies at most ~160 KB of UTF-8 Persian |
| `XLSX_PACKAGE_LIMITS.MAX_ENTRIES` | 256 | 32 sheets + one rels file per sheet + the shared table is well under a hundred parts; a spreadsheet's expansion shape is "many parts" |
| `MAX_ENTRY_UNCOMPRESSED_BYTES` | 4 MiB | one part's ceiling; the DOCX reader's own number, kept IDENTICAL so one ZIP policy governs both formats |
| `MAX_INFLATED_BYTES` | 12 MiB | the aggregate budget. **Larger than the compressed ceiling on purpose**: repeated administrative values compress ~8–12×, so a 1.5 MiB workbook legitimately inflates past 12 MiB |
| `MAX_COMPRESSION_RATIO` | 200 | the DOCX reader's number, kept identical |
| `MAX_PART_NAME_LENGTH` | 200 | a name long enough to be a payload is refused |
| `MAX_RELATIONSHIPS` | 512 | relationships across every `.rels` part this reader opens |
| `MAX_XML_ELEMENTS` | 200 000 | elements per XML part |
| `XLSX_EXTRACTION_LIMITS.MAX_TEXT_CHARS` | 80 000 | **pinned to `MAX_ATTACHMENT_CONTENT_CHARS`** by the spec |
| `MAX_WORKSHEETS` | 32 | a year of monthly sheets |
| `MAX_CELLS` | 20 000 | ≈ a 200×100 table |
| `MAX_SHARED_STRINGS` | 20 000 | a table's distinct values |
| `MAX_CELL_TEXT_CHARS` | 8 000 | one cell; longer than any cell a person writes |
| `MAX_XML_DEPTH` | 64 | two orders of magnitude above OOXML's real nesting, far below where a recursive walk is a stack question |
| `PARSE_TIMEOUT_MS` | 8 000 | the wall-clock budget; on expiry the thread is TERMINATED |
| `WORKER_HEAP_MB` / `WORKER_YOUNG_HEAP_MB` | 256 / 32 | the declared heap — the thread fails at a bound this repository chose, not at the machine's |
| `XLSX_MAX_PASSAGES` | 40 | `MAX_TEXT_CHARS / LETTER_SEARCH_CHUNK_CHARS`, pinned against the real passage constants |

EVERY BOUND IS A REFUSAL WITH A CODE, NEVER A TRUNCATION. That is the phase's central promise, and a limit that silently
dropped the twentieth worksheet would break it for exactly the query nobody tested.

The character ceiling is enforced **while building**, not after: checking `text.length` on a finished string would mean
holding a string far larger than the ceiling before refusing it, so the renderer refuses the moment the total would cross
`maxChars`, and the reader keeps a running bound over cell text so a hostile workbook cannot allocate its way to that point.

---

## 6. The failure vocabulary, and the projection split

25 machine codes, all in `XLSX_EXTRACTION_FAILURES`. They are kept separate from the shared `ATTACHMENT_CONTENT_SKIP_REASONS`
for one reason: several describe the **ATTEMPT** rather than the file, and the projection must treat those oppositely.
`XLSX_FAILURE_SKIP_REASONS` in `attachment-text-extraction.ts` is the ONE place a code becomes an operator reason — a total
`Record`, so a new code without a decision is a compile error.

The operator vocabulary is deliberately SMALLER than the reader's (15 reasons against 25 codes), because an operator reading
a skip reason needs the fact that changes what they do next:

| Reader code | Operator reason | Projection treatment |
| --- | --- | --- |
| `xlsx_macro_enabled`, `xlsx_encrypted`, `xlsx_package_invalid`, `xlsx_entry_rejected`, `xlsx_limit_exceeded`, `xlsx_unsupported_feature`, `xlsx_part_missing`, `xlsx_content_type_invalid`, `xlsx_relationship_invalid`, `xlsx_external_relationship`, `xlsx_xml_invalid`, `xlsx_no_text`, `xlsx_ole_container` | their own reason (`xlsx_ole_container` → `encrypted_or_password_protected`, because a legacy `.xls` and a password-protected package are the SAME BYTES) | **DEFINITIVE** — the file itself is not content-searchable, so a passage claiming otherwise is stale and must be withdrawn |
| `xlsx_worksheet_limit_exceeded`, `xlsx_cell_limit_exceeded`, `xlsx_cell_text_limit_exceeded`, `xlsx_shared_string_limit_exceeded`, `xlsx_xml_complexity_exceeded` | `xlsx_limit_exceeded` — "this workbook is larger than this phase will read" | **DEFINITIVE** |
| `xlsx_text_limit_exceeded` | `passage_limit_exceeded` | **DEFINITIVE** — the passage family cannot represent the text, the same product fact the text and DOCX paths report |
| `xlsx_type_conflict` / `xlsx_signature_missing` / `xlsx_size_limit_exceeded` | `mime_mismatch` / `invalid_signature` / `size_limit_exceeded` | **DEFINITIVE** — the shared vocabulary already names these facts |
| `xlsx_parser_timeout`, `xlsx_parser_resource_limit`, `xlsx_parser_internal_error` | their own reasons | **TRANSIENT** — they describe the attempt, so an earlier complete projection survives |

`DEFINITIVE_EXTRACTION_FAILURES` in `letter-search-source.service.ts` gained the twelve XLSX file-level reasons and
deliberately did **not** gain the three parser ones, with the reason written next to them.

---

## 7. The passage family, and authorization

**NO NEW PASSAGE FAMILY.** XLSX text joins the existing `#c` attachment-content family, unchanged:
`MAX_ATTACHMENT_CONTENT_CHUNKS = 40` windows of `LETTER_SEARCH_CHUNK_CHARS = 2000`. `XLSX_MAX_PASSAGES` exists only to state
that `80 000 / 2 000 = 40`, and the spec pins it against the real constants. `letter-search-passages.ts` was **not modified**.

**NO AUTHORIZATION CHANGE, AND NONE NEEDED.** The XLSX branch sits behind the same gates every other format sits behind and
adds nothing to them:

1. `attachmentContentEligibility` — the attachment row must carry a supported MIME type and a size inside the ceiling
   (checked again at authorization time by the adapter, with the SAME one function);
2. the letter-level authorization predicate in `letter-search-source.service.ts` and in the adapter — untouched;
3. the passage id is `${letterId}#c${attachmentId}_${index}`, derived from the letter and the attachment and carrying
   nothing else.

A spreadsheet cannot widen the authorized set by one row, because nothing this phase added participates in the predicate.
The route's own allowlist already contained the XLSX MIME type before this phase; what changed is that the type can now be
READ.

---

## 8. Determinism

The extraction is a pure function of the bytes: no clock, no locale, no configuration, no randomness, no network, no
filesystem. Concretely, the properties the specs assert:

* the same bytes produce byte-identical text on every call;
* worksheet order is the workbook part's order, cells are in document order, and nothing is sorted;
* numbers keep their stored lexical form — a serial date stays a number and is never converted in the reader's locale;
* no formula is evaluated, so no cell's text depends on the machine that reads it;
* Persian orthography, the ZWNJ (`\u200c`) and Persian digits survive unchanged, because NO normalizer runs inside the
  reader: normalization is the SHARED one, downstream, so a `.txt`, a PDF, a `.docx` and an `.xlsx` cannot disagree about
  what a word is.

---

## 9. What was measured

### 9.1 Unit — `xlsx-text-extraction.spec.ts` (55 tests, all passing)

Two levels on purpose: the contract and the reader are asserted DIRECTLY (pure functions of the bytes, so a failure names
the reader), while the entry point is asserted **through a real worker**, where a broken isolation boundary shows up.

| Group | Cases |
| --- | --- |
| Contract | character ceiling pinned to `MAX_ATTACHMENT_CONTENT_CHARS`; byte ceiling between the text and storage bounds; passage ceiling covers the character ceiling; entry ceilings sane; closed vocabulary + guard; MIME recognition |
| Reader | canonical workbook → exact expected text; counts and skipped-sheet counts; determinism; Persian/ZWNJ/digits; runs concatenated and phonetic hint dropped; hidden sheet and chart part excluded; error cell = no text but keeps its column; stored numeric lexical value; unknown cell type refused; shared-string index shape/range; cell outside a row; a line break cannot forge a row; an all-hidden workbook |
| Bounds | cells, worksheets, shared strings, one cell, characters, aggregate inflated budget, entry count, per-entry ceiling, XML element count, XML depth, package bytes — each asserted as its CODE |
| Package policy | OLE by name; no ZIP signature; truncated container; traversal name; duplicate name; VBA project; macro-enabled content type; wrong workbook content type; worksheet with no worksheet type; missing worksheet part; missing shared-string table; external sheet relationship; `<externalReference>`; nameless sheet; `r:id` naming no relationship |
| XML policy | DTD; undeclared entity; CDATA; malformed part; UTF-16 part |
| Worker | canonical extraction through `new Worker`; wrong declared type; oversized object; OLE before a thread exists; **budget expiry → `xlsx_parser_timeout` with the thread terminated**; a parse after a terminated one still works; an all-hidden workbook → `xlsx_no_text` |

### 9.2 The shared entry point — `attachment-text-extraction.spec.ts` (43 tests, all passing)

The XLSX block added to the existing suite asserts the ceiling through the ONE function both the projection and the adapter
call, a real package extracted through `extractAttachmentContent` (normalized like every other format, with all three
negatives absent), the exhaustive code→reason mapping, the deliberate collapsing of five structural capacities onto
`xlsx_limit_exceeded`, the OLE → `encrypted_or_password_protected` mapping, and the definitive/transient split.

Two existing assertions were updated as part of the phase: the accepted-type list (exactly one member added) and the
"refused upload types" loop (the spreadsheet member removed, because it is now read). Both changes are the kind a phase
should be forced to make explicitly, which is why the list was asserted exactly in the first place.

### 9.3 The correspondence suite as a whole

`jest correspondence` → **19 suites, 516 tests, all passing** (56 s). Nothing outside the module changed behaviour.

---

## 10. Gates

| Gate | Command | Result |
| --- | --- | --- |
| TypeScript (production) | `tsc --noEmit -p tsconfig.json` | **clean** (exit 0). This project includes `src/**/*` and EXCLUDES `**/*spec.ts` and `test/**`, so this gate covers the five source modules and the two modified source files — not the specs or the fixtures |
| TypeScript (phase files) | `tsc --noEmit` over the phase's specs, fixtures and E2E scenario, through a temporary config that extends `tsconfig.json` and adds `types: ["node", "jest"]` | **clean** (exit 0) — see §10.1 |
| ESLint | `eslint` over the 11 touched files | **clean** (0 problems) |
| Prettier | `prettier --check` over the 11 touched files | **clean** after one `--write` pass |
| Whitespace | `git diff --check` (this phase's paths) | **clean** |
| Unit | `jest correspondence/xlsx-text-extraction correspondence/attachment-text-extraction --runInBand` | **98 passed** |
| Module suite | `jest correspondence --runInBand` | **516 passed** |

### 10.1 Why the second TypeScript gate exists

`apps/api/tsconfig.json` excludes `test/**` and `**/*spec.ts`, which is precisely how the phase-7 reconciliation defect
survived a green type check. The specs and fixtures are compiled by `ts-jest` at run time and the E2E scenario is not
compiled by anything until it is executed — so this phase added an explicit check for exactly the files that gate cannot
see, rather than claiming coverage it did not have:

```
# apps/api/tsconfig.phase8-typecheck.json (created for the check, deleted afterwards)
{ "extends": "./tsconfig.json",
  "compilerOptions": { "noEmit": true, "types": ["node", "jest"] },
  "include": ["src/modules/correspondence/xlsx-text-extraction.spec.ts",
              "src/modules/correspondence/attachment-text-extraction.spec.ts",
              "test/xlsx-fixtures.ts",
              "test/docx-fixtures.ts",
              "test/correspondence-search-source.e2e-spec.ts"] }
```

Two ESLint findings were fixed rather than suppressed: an unused type import, and an unused `MACRO_ENABLED_FRAGMENT`
constant that the content-type map's own `declaresMacroEnabled` flag had made redundant.

---

## 11. The E2E, and its status

Two scenarios were added to `test/correspondence-search-source.e2e-spec.ts`, modelled on the DOCX ones:

1. **`FINDS a token from the LAST VISIBLE SHEET of a real XLSX, and never the hidden or chart ones`** — the workbook is
   uploaded through the module's own route into real MinIO, extracted by the real reader in a worker thread, projected by
   the real lifecycle hook, and retrieved by the real `GET /search`. Positive: a SHARED-STRING token on sheet one (the cell
   type that needs the second relationship resolved) and the token on the LAST visible sheet. Negatives, all present in the
   same bytes: a hidden sheet's cell, a chart part's value and a phonetic hint — checked both in the indexed
   `SearchDocument` rows and through the search endpoint. Plus: the content family exists and is bounded by
   `MAX_ATTACHMENT_CONTENT_CHUNKS`, and the name passage still exists.
2. **`refuses a macro-enabled XLSX package by name, and still indexes the file name`** — a VBA project in the package →
   `xlsx_macro_enabled`, **zero** content passages, the last-sheet token unfindable, and the name passage untouched.

**STATUS: WRITTEN, NOT RUN — SUPERSEDED BY §18, WHICH RAN IT.** The suite requires PostgreSQL + pgvector, the correspondence database, Core, MinIO and the
seed data — the real stack this environment does not have. It was formatted and linted with the rest of the phase's files,
and it type-checks under the phase's explicit test-scope check (§10.1), so what is missing is the infrastructure, not the
evidence that the code compiles. Running it is the one gate this phase leaves for the disposable-infra step:

```
cd apps/api
npm run test:e2e -- correspondence-search-source
```

**PHASE 8A EXECUTED IT AND IT PASSED — 70/70 — after correcting ONE probe in scenario 2, and the correction is a test
fact, not a production one (see §18).** The paragraphs above are left exactly as phase 8 wrote them, as the record of what
that session did and did not do.

The exact same assertions were already proven at the unit level (§9.1: 55 tests), so what the E2E adds is the *production*
path — route → storage → worker → lifecycle hook → projection → search endpoint — not the reader's behaviour.

---

## 12. Backfill and reconciliation

**THE BACKFILL NEEDS NO CHANGE.** `letter-search-backfill.cli.ts` reprojects letters through the same source service and the
same lifecycle hooks the send path uses, so an existing letter's spreadsheet attachment is picked up on the next
reprojection with no new flag and no new argument.

**THE RECONCILER WAS VERIFIED, NOT ASSUMED** — this is the phase-7 latent defect §12.2 warned about, and the checklist item
was to confirm it stayed fixed for every field an XLSX needs. Read back from
`scripts/reconcile-correspondence-letter-search.ts`:

* the deep content check selects exactly `{ id, letterId, fileName, mimeType, size, storageKey }` (lines 552–559) —
  `fileName` is present, with the comment explaining why its absence was a real defect rather than a stylistic gap;
* the row filter is `mimeType: { in: [...SUPPORTED_ATTACHMENT_CONTENT_MIME_TYPES] }`, so XLSX rows are included
  **automatically** by the set membership this phase added, with no second list to keep in step;
* the read is bounded by `attachmentContentByteCeiling(attachment.mimeType)`, the ONE function that now returns 3 MiB for
  XLSX — so the deep check reads exactly what the write path would have read;
* `fileName` is passed into `extractAttachmentContent`, so the declaration/extension comparison is not skipped;
* the outcome is classified with `isDefinitiveExtractionFailure`, which knows the twelve new XLSX file-level reasons, so an
  XLSX that has rows but is now definitively unextractable is reported as drift, while a parser-level failure is counted as
  a state rather than a defect.

No file in `scripts/` was modified by this phase, and nothing in `scripts/` is covered by `tsconfig.json` — which is exactly
how the phase-7 defect survived, and why this check was performed by reading the source rather than by compiling it.

---

## 13. Known limitations — what this phase does NOT claim

| Not claimed | Why, and what happens instead |
| --- | --- |
| **No OCR, no image text** | An `.xlsx` of scanned images is `xlsx_no_text`, exactly as a scanned PDF is `pdf_no_text_layer` |
| **No `.xls`** (legacy binary) | An OLE container → `xlsx_ole_container`, reported as `encrypted_or_password_protected` because a legacy `.xls` and a password-protected package are the same bytes and this phase holds no key |
| **No `.xlsm` / `.xltm` / any macro-enabled variant** | `xlsx_macro_enabled` — a POLICY refusal, before parsing |
| **No `.xlsb`, `.ods`, `.numbers`** | Not on the route's allowlist; if they ever are, they are `unsupported_format` until a phase reads them |
| **No formula evaluation** | Only the producer's cached result is indexed. A formula cell with no cached value contributes nothing, which is truthful: the file does not carry that text |
| **No number or date formatting** | A date serial stays the number. Reformatting would make the SAME file produce DIFFERENT search text on two machines, which breaks determinism for the whole pipeline |
| **Hidden sheets are not indexed** | Declared policy (§4.2), counted and reported (`skippedHiddenSheets`) so the decision is never invisible |
| **Charts, drawings, comments, text boxes are not indexed** | They are not cell text of a visible sheet. A spreadsheet's chart labels do not appear in Search, and this is stated rather than implied |
| **`<definedName>` is not indexed** | These are formulas, not text |
| **Rich-text RUN BOUNDARIES are lost** | Runs are concatenated, which keeps the words. Bold-vs-normal is presentation, and Search does not index presentation |
| **A workbook over 3 MiB is not read** | `xlsx_size_limit_exceeded`. Its FILE NAME keeps working exactly as before the phase |
| **No structural repair is ever attempted** | A package that contradicts itself is refused with the code that names the contradiction. Repair would mean guessing what a corrupt producer meant |

Every one of these is a REFUSAL WITH A CODE, so an operator can count it, and none of them is a silent truncation.

---

## 14. Deferred work, with prerequisites

| Item | Reason | Prerequisite |
| --- | --- | --- |
| `.xls` (BIFF8) | A completely different container and record format; no bounded reader exists in this repository | A phase that owns an OLE2 compound-file reader, which is larger than this one |
| Encrypted OOXML (ECMA-376 agile encryption) | Needs a key this system never stores for an attachment | A product decision about storing passwords, and a crypto review |
| Numeric/date FORMATTING (the number-format table) | Deliberate: determinism outranks prettiness (§13) | A locale contract outside this module, which does not exist |
| Chartsheet and dialog-sheet text | They carry no `<c>` grid; the data they show lives in worksheets already read | Nothing — this is the correct answer, recorded so it is not "rediscovered" as a gap |
| Hidden-sheet indexing | Declared policy | A product decision, and a different answer for "author did not send" vs "reader could not read" |
| Running the two E2E scenarios | Needs the real stack | Verified disposable infra (§11) |

---

## 15. Changed files and commit

New (6):

| File | Lines | Nature |
| --- | --- | --- |
| `apps/api/src/modules/correspondence/xlsx-extraction-contract.ts` | 271 | MIME + 3 limit records + closed 25-code vocabulary + guard + result union; **no imports** |
| `apps/api/src/modules/correspondence/xlsx-ooxml-workbook.ts` | 1279 | the reader: package prologue, sheet loop, shared-string lookup, worksheet walk, cell type table, renderer, entry function |
| `apps/api/src/modules/correspondence/xlsx-text-extraction.ts` | 392 | the entry point: cheap checks, spawn, budget, reply validation |
| `apps/api/src/modules/correspondence/xlsx-text-extraction.worker.ts` | 105 | the isolated thread |
| `apps/api/src/modules/correspondence/xlsx-text-extraction.spec.ts` | 639 | 55 tests: contract, reader, bounds, package/XML policy, real worker |
| `apps/api/test/xlsx-fixtures.ts` | 489 | ZIP-based workbook fixtures, reusing `buildZip`/`escapeXml` from `docx-fixtures.ts` |

Modified (4):

| File | Δ | Nature |
| --- | --- | --- |
| `apps/api/src/modules/correspondence/attachment-text-extraction.ts` | +182 / −0 | MIME set member, byte ceiling, `XLSX_FAILURE_SKIP_REASONS`, dispatcher branch, `extractXlsxAttachmentContent`, 15 skip reasons |
| `apps/api/src/modules/correspondence/attachment-text-extraction.spec.ts` | +126 / −3 | the XLSX block, plus the two forced assertions (accepted-type list, refused-type loop) |
| `apps/api/src/modules/correspondence/letter-search-source.service.ts` | +28 / −0 | the twelve definitive XLSX reasons, with the three transient ones deliberately absent |
| `apps/api/test/correspondence-search-source.e2e-spec.ts` | +166 / −13 | the two XLSX scenarios, and `MAX_ATTACHMENT_CONTENT_CHUNKS` imported for the bound assertion |

Plus this report (new).

**NOT modified:** `letter-search-passages.ts`, `correspondence-attachment.service.ts` (the route already allowed the type),
every `docx-*.ts` (reused, never edited), `scripts/**`, `prisma/**`, every `package.json`, and every lockfile. **No new
dependency was added.**

Staging discipline: HEAD and `git status --short` were recorded before the first edit; each of the ten paths was verified to
be `HEAD + only this phase's hunks` before staging; each file was staged by its own explicit path. No `git add .`, no
`reset --hard`, no `clean`, no `stash`, no `checkout -- .`. The four correspondence files already modified before this phase
(`correspondence.controller.ts`, `correspondence-signature.service.ts`, `correspondence-inbox.source.ts`,
`dto/letter.dto.ts`) were read only and were **not** touched, staged or reverted.

| Commit | Message | Files |
| --- | --- | --- |
| `0d7bc5f` | `feat(correspondence): index authorized XLSX cell text (PHASE SEARCH-CORRESPONDENCE-8)` | 10 files, **+3677 / −16** |
| `9bc2bcd` | `docs(correspondence): record the phase-8 XLSX extraction evidence` | 1 file, +528 (this report) |

The code commit was verified after the fact with `git show --stat 0d7bc5f`: exactly the ten paths above, nothing else, and
`git status --short` scoped to those ten paths is clean afterwards. The documentation commit that follows carries this file
and one further commit records its hash, exactly as the previous phase did.

---

## 16. Operational rollout

1. **Nothing to migrate.** No schema change, no new table, no new column, no new index, no new environment variable, no new
   dependency. A deployment of this commit is behaviour-compatible with the previous one except that a spreadsheet
   attachment now contributes a content passage.
2. **Existing letters are not reprojected automatically.** A letter sent before this phase keeps the projection it has (name
   passage, no content passage) until something reprojects it. To index historical spreadsheets:
   `npm run search:backfill:correspondence -- --tenant=<uuid>` (dry-run first), then re-run without `--dry-run`.
3. **Verify, do not hope:** `npm run search:reconcile:correspondence -- --tenant=<uuid> --content` compares what the index
   holds against what the readers produce NOW, per attachment, and reports two kinds of divergence: content indexed but
   definitively unextractable (drift), and content missing but extractable (a failed reprojection).
4. **Watch the counters, not the text.** A sanitized log line may carry `xlsx_no_text`, `xlsx_limit_exceeded`,
   `xlsx_macro_enabled` and the counts (`worksheetCount`, `cellsRead`, `sharedStringsRead`, `textChars`). It never carries
   a cell value, a sheet name, a storage key or a passage id.
5. **A transient failure is not an incident.** `xlsx_parser_timeout` / `xlsx_parser_resource_limit` /
   `xlsx_parser_internal_error` mean this process could not finish — the projection that already exists stays, because
   withdrawing a correct projection on a hiccup is worse than a stale one.

---

## 17. Final status

**COMPLETE**, and — as of §18 — the gate this phase left unrun has been RUN and passed (70/70), after one correction to a
phase-8 *test fixture*. One item remains explicitly deferred for infrastructure (§14).

The phase delivers exactly what it set out to: a bounded, secure, deterministic reader for `.xlsx` cell text, integrated
into the EXISTING `correspondence.letter` source and the EXISTING `#c` passage family, with no new source, no new family, no
new table, no new route and no new dependency — behind the module's unchanged authorization predicate, with every refusal a
code from a closed vocabulary and every ceiling a declared number with a test against it.

---

## 18. PHASE SEARCH-CORRESPONDENCE-8A — the real acceptance, the probe correction, the reconciliation readiness

### 18.1 Headline

**The outstanding gate is CLOSED.** `npm run test:e2e -- correspondence-search-source` ran against a re-attested
disposable cluster and an isolated MinIO of this phase's own: **70 tests, 70 passed**.

The FIRST run of the same bytes gave **69 passed, 1 failed** — scenario 2 — and that failure was a defect in the phase-8
**fixture**, not in any production file: the probe string shared three tokens with the phase-6 DOCX macro probe, so the
semantic arm legitimately brought the neighbouring letter back as a second card. The correction is one file, one fixture
name and one assertion; the reader, the dispatcher, the worker, the projection, the adapter and every bound are
byte-identical to `0d7bc5f`.

### 18.2 The environment, re-attested before anything was written

| Fact | Value read in this session |
| --- | --- |
| live container | `aria-e2e-postgres-verify`, `pgvector/pgvector:pg16`, up, `127.0.0.1:5545->5432` |
| backing volume | `aria-e2e-verify-pgdata` (its own volume, `docker inspect`) |
| live `system_identifier` | `7704644251246288933` (`SELECT system_identifier FROM pg_control_system()`) |
| expected / forbidden | equals `E2E_PG_EXPECTED_SYSTEM_ID`; **not** in `E2E_PG_FORBIDDEN_SYSTEM_IDS` (`7680696431275933734`, `7696399482676613158`) |
| PostgreSQL | 16.15 (Debian 16.15-1.pgdg12+2) |
| databases | nine owner databases on **that** cluster (`core`, `cms`, `correspondence`, `hr`, `commerce`, `production`, `finance`, `observability`, `inventory`); the pinned `db:migrate` chain and `db:seed` (under `E2E_SEED_OPT_IN` / `E2E_SEED_ALLOWED_DBS` / `E2E_SEED_ALLOWED_HOSTS=localhost`) ran against it |
| the forbidden clusters | `ariya-dev-postgres` (`:15433`) and `aria-erp-postgres` (`:5433`) were never written to |

**The object store needed the same correction phase 5A made, and for the same reason.** `apps/api/.env.e2e` points at
`http://localhost:19000`, which is `ariya-dev-minio` — the **development** store. This run was given its own container
instead, and the override was passed in the **process environment**, which `dotenv.config()` in `test/jest-setup.ts` and
`test/global-setup.ts` does not override (`override: false`), so `.env.e2e` stays untouched and uncommitted:

```
docker run -d --name aria-e2e-minio-8a -p 127.0.0.1:19500:9000 -p 127.0.0.1:19501:9001 \
  -e MINIO_ROOT_USER=aria-e2e -e MINIO_ROOT_PASSWORD=aria-e2e-secret \
  -v aria-e2e-8a-minio-data:/data minio/minio:RELEASE.2025-07-23T15-54-02Z server /data
```

with `MINIO_HOST`/`MINIO_PORT`/`MINIO_ENDPOINT`/`MINIO_PUBLIC_URL`/`MINIO_ACCESS_KEY`/`MINIO_SECRET_KEY`/
`MINIO_BUCKET=aria-e2e-8a`/`MINIO_REGION` passed the same way.

**That the override took effect is not assumed — it is falsifiable, and it was checked both ways.** The application
created the bucket `aria-e2e-8a` inside the isolated container (the `MinioProvider` calls `ensureBucket` before the first
write); the development store's data directory (`/bitnami/minio/data` on `ariya-dev-minio`) holds only `aria-erp-dev` and
`aria-media`, with **no** `aria-e2e-8a` bucket and modification times older than this run — so no request of this run
reached it.

### 18.3 The command, and the two runs

```bash
cd apps/api
npm run test:e2e -- correspondence-search-source
```

which expands to the repository's own script, unmodified:

```
node --experimental-vm-modules ../../node_modules/jest/bin/jest.js \
  --config ./jest-e2e.json --detectOpenHandles --forceExit correspondence-search-source
```

| Run | Result | Time |
| --- | --- | --- |
| 1 — the committed phase-8 bytes | **69 passed, 1 failed** (70 total) | 78.9 s |
| 2 — after the fixture correction of §18.5 | **70 passed, 70 total** | 67.4 s |

Both runs executed the real bootstrap first (per-owner `prisma migrate deploy` for all nine owners, then `db:seed` under
the existing allowlists), then the suite's own graph (`CorrespondenceModule`, `SearchModule`, `TrashModule`,
`PrismaModule`, `RbacModule`, `TenantModule`, `InboxSourceModule`), with the JWT guard doubled for identity only and the
embedding provider doubled through the real adapter at `127.0.0.1:4653` — the two seams the suite already declared.

**Scenario 1 (visible worksheets) passed in BOTH runs**, including every negative it carries: the token on the LAST
VISIBLE sheet, a SHARED-STRING token from sheet one, and the absence of the hidden sheet's cell, the chart part's value
and the phonetic hint — read back from the real `SearchDocument` rows AND probed through `GET /search`. The PDF, DOCX,
name-passage, authorization, tenancy, trash and idempotence tests all passed as well.

### 18.4 The one failure, diagnosed from the run rather than guessed

Scenario 2 is `refuses a macro-enabled XLSX package by name, and still indexes the file name`. It failed on its LAST
assertion:

```
    expect(received).toEqual(expected) // deep equality
    - Expected  - 0
    + Received  + 1
      Array [
        "15bb705b-…",
    +   "97f97d59-…",
      ]
      at Object.<anonymous> (test/correspondence-search-source.e2e-spec.ts:2743:75)
```

— an assertion that the name probe returns THIS letter and only it. The suite failed nowhere else: **the refusal itself,
the zero content passages, and the `XLSX_SENTINELS.LAST_CELL` probe all behaved**.

A temporary diagnostic line (added for the measurement, removed in §18.5, never committed) printed each returned card with
the arm that found it. The reproduction — the two macro scenarios selected, so that both fixtures exist — produced:

```
8A-DIAG [
 {"id":"0d8e0fd3-…","matchedBy":{"lexical":true,"semantic":true},"score":0.332,
  "snippet":"macro-enabled-spreadsheet-probe.xlsx"},
 {"id":"9a5ee453-…","matchedBy":{"lexical":false,"semantic":true},"score":0.2012,
  "snippet":"macro-enabled-policy-probe.docx"}]
```

The extra card is **the DOCX macro letter from the preceding test**, admitted by the **semantic arm alone**. The mechanism
is in the committed code, not in the guess:

* the lexical arm builds `plainto_tsquery('simple', …)`, which **ANDs every token** (`search.repository.ts`) — and the DOCX
  letter has no `spreadsheet` token, which is exactly why `lexical` is `false` for it;
* `SearchQueryDto` has **no `mode` parameter** (the query contract is `q`, `limit`, `offset`, `sourceType`, and the pipe
  rejects anything else), and the service derives `HYBRID` whenever an embedding exists (`search.service.ts`);
* the embedding is the suite's deterministic 1536-dimension double, which places every token in its own hashed bucket — so
  `macro-enabled-policy-probe` shares `macro`, `enabled` and `probe` with `macro-enabled-spreadsheet-probe`, and the cosine
  similarity clears `MIN_SEMANTIC_RESULT_SIMILARITY` (0.35).

**Nothing was disclosed and no rule was broken.** The second card is the same sender's own letter, in the same tenant,
whose own NAME passage genuinely carries those three tokens; the refused package contributed nothing. The defect is the
phase-8 fixture's choice of probe, which violated the suite's own stated discipline — the one its neighbouring constant
spells out: *"`xzqv` occurs in no other fixture, body, subject or file name"*.

### 18.5 The correction — one file, test-only

| Change | Nature |
| --- | --- |
| reader, worker, dispatcher, projection, adapter, bounds, vocabulary | **untouched** — no production file differs from `0d7bc5f` |
| do-not-weaken guarantees | every assertion kept; the exact-set assertion is **kept**, not softened to `toContain`; no guard, ceiling, threshold or pinned system identifier was changed to make anything pass |

In `test/correspondence-search-source.e2e-spec.ts`:

1. the scenario-2 fixture's file name becomes **`qzxw8-macrobytes-vj4k.xlsx`**. `qzxw8`, `macrobytes` and `vj4k` occur in
   no other fixture, body, subject or file name (checked by searching the test tree), which is what makes the exact-set
   assertion a statement about THIS file's name passage again;
2. the name deliberately **says nothing about macros**, which turns §4 of the acceptance ("renaming does not bypass
   byte-driven validation") into a property of the fixture instead of a claim about it: the package is refused for the
   `xl/vbaProject.bin` it contains, under a name that advertises nothing;
3. the assertion is strengthened by one line: the returned card's **snippet** must carry the file name — so what answered
   is the NAME passage, which text from a refused package could not produce;
4. the reason the probe must be unique is written at the fixture, next to the measurement that found it, so the next phase
   inherits the constraint rather than the bug.

### 18.6 Gates, exact commands and outcomes

| Gate | Command | Result |
| --- | --- | --- |
| E2E (THE gate) | `npm run test:e2e -- correspondence-search-source` | **70 passed, 70 total**, 1 suite, 67.4 s |
| TypeScript (production) | `tsc --noEmit -p tsconfig.json` | exit 0 |
| TypeScript (test scope) | temp config (§18.6.1) over the two specs, the three fixtures and the E2E | exit 0 |
| ESLint | `eslint test/correspondence-search-source.e2e-spec.ts` | 0 problems |
| Prettier | `prettier --check test/correspondence-search-source.e2e-spec.ts` | clean |
| XLSX + dispatcher units | `jest --runInBand correspondence/xlsx-text-extraction correspondence/attachment-text-extraction` | **98 passed** (2 suites) |
| Module suite | `jest --runInBand correspondence` | **516 passed** (19 suites) |
| Whitespace | `git diff --check` on the changed path | clean |

#### 18.6.1 The test-scope config needs two overrides, and phase 8's excerpt did not say so

```json
{ "extends": "./tsconfig.json",
  "compilerOptions": { "noEmit": true, "rootDir": ".", "types": ["node", "jest"] },
  "exclude": [],
  "include": ["src/modules/correspondence/xlsx-text-extraction.spec.ts",
              "src/modules/correspondence/attachment-text-extraction.spec.ts",
              "test/xlsx-fixtures.ts", "test/docx-fixtures.ts",
              "test/correspondence-search-source.e2e-spec.ts"] }
```

Without `"exclude": []` the inherited `exclude` (`test`, `**/*spec.ts`) wins and `tsc` reports **TS18003 "No inputs were
found"** — an exit code that looks like a pass while checking nothing. Without `"rootDir": "."` the inherited `src` rootDir
makes the E2E scenario fail **TS6059**. Both were hit in this session, and both are written down here because a check that
silently does nothing is worse than no check. The file is created for the run and deleted afterwards.

#### 18.6.2 Two pre-existing, unrelated observations (not fixed, not caused by this phase)

1. `test/hr.e2e-spec.ts:3574` does not compile — `TS7005: Variable 'leaveRequestA' implicitly has an 'any' type`. It only
   surfaces when the whole `test/**` tree is collected (which a bare `-t` filter does); the correspondence-only gate never
   touches it. Unrelated, out of scope, left exactly as found.
2. The phase-6 assertion in the DOCX macro scenario (`toEqual([macroDraft.id])`) carries the same latent fragility this
   section removed from the XLSX scenario: it holds today only because the XLSX letter is created later in the file.
   Recorded, not changed — it is not this phase's test.

### 18.7 Historical reconciliation readiness — read-only, measured

**THE TOOL HAS NO WRITE MODE, so the dry run is the tool.** `scripts/reconcile-correspondence-letter-search.ts` states and
implements it: *"it WRITES nothing: no upsert, no delete, no repair (repair is `letter-search-backfill.cli.ts`)"*. There is
therefore no write-enabled reconcile to avoid, and nothing had to be invented to have a safe dry run.

```
cd apps/api
npx ts-node scripts/reconcile-correspondence-letter-search.ts \
  [--tenant=<uuid>] [--batch=<n>] [--examples=<n>] [--content] [--max=<n>]
```

| Question | Answer, from the source and from the runs |
| --- | --- |
| Does `--content` include XLSX? | **Yes, automatically.** The deep check filters `mimeType: { in: [...SUPPORTED_ATTACHMENT_CONTENT_MIME_TYPES] }` — the ONE set phase 8 added the spreadsheet type to — so there is no second list to keep in step |
| How are eligible XLSX attachments identified? | the shared content-type set at the attachment level; the read is bounded by `attachmentContentByteCeiling(mimeType)` (3 MiB for XLSX), and `fileName` is passed to `extractAttachmentContent` so the declaration/extension comparison is not skipped (the phase-7 defect stays fixed) |
| Tenant-safe? | `--tenant` scopes PASS 1 (letters, and their attachments and archives). The deep content pass and the orphan pass are not tenant-filtered; they print **counts and entity ids only** — never a file name, storage key, snippet or text |
| Deleted letters excluded? | **Yes, explicitly**: `deletedAt !== null` is reported once as `trashed but still indexed` and skipped, so a trashed letter is never counted as drift. Attachments that no longer exist surface as `stale or orphan passage`; index rows with no parent letter as `orphan parents` |
| Idempotent? | The reads are: two runs of the same corpus produced identical numbers. The WRITE path's idempotence is asserted by the suite's own green test `re-indexes idempotently: repeated refreshes and a real backfill write ONE passage per attachment` (part of the 70) |
| Expected candidate count | **measured on the corpus `apps/api/.env` declares (`:15433`): 14 letters (12 active), 0 attachment rows — therefore 0 eligible XLSX candidates, and 0 indexed passages for this source.** The deployed corpus was **not** measured (§18.7.1) |

Measured output, both modes, read-only, on that corpus:

```
=== CORRESPONDENCE LETTER SEARCH RECONCILIATION (read-only) ===
letters scanned   : 14
passages expected : 17
passages found    : 0
orphan parents    : 0
content deep check: skipped (pass --content to re-read eligible files)   # without --content
content deep check: 0 file(s) re-read, 0 unreadable                      # with --content --max=25
findings          : missing archive passage 3 · missing body passage 12 · missing passages 12
exit code         : 2 (divergence, as designed)
```

#### 18.7.1 What is NOT ready, stated plainly

1. **The deployed corpus is unmeasured.** No credentials for `aria-erp-postgres` (`:5433`) exist in this workspace's
   `apps/api/.env`, and that cluster was not contacted. The two read-only commands above must be run **there** before any
   write-enabled backfill is authorised; a candidate count of 0 on a dev corpus with no attachments is not evidence about a
   corpus that has real ones.
2. **The dev corpus has no projection at all** (0 passages for 17 expected), so its next step is a structural backfill —
   which is the WRITE path, and it was **not** run.
3. **`--content` was exercised, not stressed**: with zero eligible attachments it re-read 0 files. Its per-file behaviour is
   proven by the earlier phases' runs and by this phase's E2E, not by a corpus measurement.

### 18.8 Git

| Fact | Value |
| --- | --- |
| branch / HEAD before | `ui-redesign` / `49d0b16` |
| code changed by 8A | `apps/api/test/correspondence-search-source.e2e-spec.ts` — the only file with a real change |
| docs changed by 8A | `docs/reports/PHASE-SEARCH-CORRESPONDENCE-8-XLSX-EXTRACTION.md` |
| commit | **`0e84447`** — `fix(correspondence): make the phase-8 XLSX macro probe unique (PHASE SEARCH-CORRESPONDENCE-8A)`, 2 files, **+276 / −7** (`git show --stat`) |
| worktree | only those two paths staged and committed; **no** pre-existing dirty file staged; no `add .`, `reset`, `clean`, `stash`, `amend` or history rewrite |
| temp artefacts | `tsconfig.phase8a-typecheck.json` created for §18.6.1 and **deleted**; the diagnostic print removed before the commit |

### 18.9 What 8A does NOT authorise

A green E2E is **necessary** and is **not** authorisation to modify historical indexed data. The write-enabled historical
backfill (`npm run search:backfill:correspondence`) was deliberately not run, and remains a separately authorised step whose
first action must be the read-only measurement of §18.7.1 on the deployment's own corpus.



