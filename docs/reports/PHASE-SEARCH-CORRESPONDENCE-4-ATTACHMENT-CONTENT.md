# PHASE SEARCH-CORRESPONDENCE-4 — SECURE ATTACHMENT CONTENT EXTRACTION & FULL-TEXT SEARCH

Reports in this series are written for the engineer who inherits the system, not for the meeting that approved
it. They state what was measured, what was deliberately not built, and which of their own claims a reader should
distrust. This one is the first in the series that reads a byte of an attachment.

---

## §1. Headline

**COMPLETE.** One genuinely accepted attachment format family (`text/plain` and `text/csv`) is selected from the
repository's own evidence, extracted through a bounded non-executing parser path, indexed as a third passage
family, authorized on every search, and proved end to end against real PostgreSQL + pgvector + real MinIO +
real `GET /search` — including the negative case this phase exists for: **a caller who can see a file name but
cannot read that file's content cannot discover the letter through a phrase inside it.**

Everything the phase requires is in the commit, not merely in the working tree. What is *not* claimed is listed
in §12, and it is a longer list than the summary above suggests.

---

## §2. Format selection — from the repository's evidence, not from convention

### 2.1 What the route actually accepts

`apps/api/src/modules/correspondence/correspondence-attachment.service.ts`:

| Fact | Measured value |
|---|---|
| Allowlist | `ALLOWED_ATTACHMENT_MIME_TYPES` — 12 MIME types (4 images, PDF, `text/plain`, `text/csv`, ZIP, `.doc`, `.docx`, `.xls`, `.xlsx`) |
| Where the MIME comes from | `file.mimetype`, i.e. **the multipart header supplied by the client**. There is no content signature check and no extension cross-check. |
| Size cap | `MAX_ATTACHMENT_BYTES` = 10 MiB, enforced three times (Multer `limits.fileSize`, the service, and a DB CHECK) |
| Storage | The existing MinIO `IStorageProvider`; the key is built server-side from ids plus `safeFileName` (basename, `[A-Za-z0-9._-]`, ≤120 chars) |

**The consequence that shapes this phase:** a client can label anything `text/plain`. The declared type is
therefore an *input*, never a conclusion, and the extractor re-decides on the bytes.

### 2.2 What the dependency tree actually contains

| Package | Version | What it is |
|---|---|---|
| `docx` | 9.8.1 | a **writer** (document generation) |
| `exceljs` | 4.4.0 | read/write for spreadsheets |
| — | — | **no PDF parser, no DOCX parser, no legacy-OLE parser, no CSV parser, no XML parser, no OCR engine** |

### 2.3 The selection

**Selected: `text/plain` and `text/csv`** — one family, one decoder, one window planner, one identity rule.

Why these, in the order the phase's own policy ranks the criteria:

1. **Genuinely accepted** by the route's allowlist, and stored through the module's existing path unchanged.
2. **No new dependency**, because none is needed. Both are decoded byte streams. Selecting PDF or DOCX would mean
   introducing an unvetted parser, which the phase brief forbids doing for convenience.
3. **They are text layers by construction**: no OCR gap, no embedded content, and no divergence between what a
   reader sees and what the bytes contain — the three properties the excluded formats cannot promise.
4. **Persian extraction is measurable and correct** (§5), including ZWNJ, Persian/Arabic digits and mixed
   RTL/LTR.
5. **One safe architecture covers both.** Each accepted MIME is nevertheless validated and tested
   independently (`attachmentContentEligibility` has its own spec cases per type; the E2E exercises `text/plain`,
   and `text/csv` is exercised through the phase-3 twin-upload fixtures, which are real CSVs).

### 2.4 The 12-format matrix, updated to say what is now TRUE

The previous phase published this matrix with a single "extraction readiness" column, because no extraction
existed. It is reproduced here with the five facts it now has to distinguish — and it lives in THIS report rather
than as an edit to that one, because the earlier report is a record of the state at that phase, and rewriting its
matrix would have made it describe a system that no longer existed when it was written.

| Declared MIME (the route's allowlist) | Accepted upload | Filename indexed | Content extraction implemented | Content extraction tested | Content Search enabled | OCR |
|---|---|---|---|---|---|---|
| `text/plain` | yes | yes | **yes** | **yes** | **yes** | no |
| `text/csv` | yes | yes | **yes** | **yes** | **yes** | no |
| `application/pdf` | yes | yes | **yes — text layer, since PHASE SEARCH-CORRESPONDENCE-5** | **yes** | **yes** | no |
| `application/vnd.openxmlformats-officedocument.wordprocessingml.document` (`.docx`) | yes | yes | **yes — standard document text, since PHASE SEARCH-CORRESPONDENCE-6** | **yes** | **yes** | no |
| `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet` (`.xlsx`) | yes | yes | no | no | no | no |
| `application/msword` (`.doc`) | yes | yes | no | no | no | no |
| `application/vnd.ms-excel` (`.xls`) | yes | yes | no | no | no | no |
| `application/zip` | yes | yes | no | no | no | no |
| `image/png` | yes | yes | no | no | no | no |
| `image/jpeg` | yes | yes | no | no | no | no |
| `image/gif` | yes | yes | no | no | no | no |
| `image/webp` | yes | yes | no | no | no | no |

**Read the "Filename indexed" column as the thing it is**: every type the route accepts is findable by its file
name, and — since the next phase — the two text types **and a PDF's text layer** are findable by what is inside
them. The **tested** column for PDF was, at the time of this report, a negative: the E2E attached a real PDF, found
the letter by the PDF's name, and proved the PDF's bytes were unreachable by every search arm. That assertion is still
in the suite and still passes — the fixture it uses is a bare header with no object graph, which is exactly the "not a
readable PDF" path — but it is no longer a statement about PDFs in general. See
`PHASE-SEARCH-CORRESPONDENCE-5-PDF-TEXT-LAYER.md`.

### 2.5 Formats intentionally left unsupported, with the reason each was refused

| Format | Decision | Reason |
|---|---|---|
| `application/pdf` | **extracted since PHASE SEARCH-CORRESPONDENCE-5** | This report's verdict — "no parser installed" — was true when it was written and stopped being true in the next phase. `pdfjs-dist` 6.5.438 (Apache-2.0, zero runtime dependencies) now reads the TEXT LAYER inside a terminable worker thread with declared byte, page, item, character, heap and wall-clock ceilings. A **scanned** PDF still has no text layer and contributes nothing (`pdf_no_text_layer`) — that half of the original reasoning was right, and it is why OCR is still explicitly out of scope. See `PHASE-SEARCH-CORRESPONDENCE-5-PDF-TEXT-LAYER.md`. |
| `.docx` | **extracted since PHASE SEARCH-CORRESPONDENCE-6** | This report's verdict — "a new security surface taken on for convenience" — was true when it was written and stopped being true two phases later, but for a reason it could not have foreseen: the phase that reads `.docx` **wrote its own** bounded ZIP-central-directory reader and used `saxes` (no DTD processing, no entity definitions, no I/O) rather than `jszip` or a writer's archive stack. The same paragraph's other claim is untouched: `.xlsx` is still not extracted, and it is still refused for exactly this reason. See `PHASE-SEARCH-CORRESPONDENCE-6-DOCX-TEXT-EXTRACTION.md`. |
| `.xlsx` | not extracted | Needs a ZIP container reader plus XML parsing with entity hardening, and — unlike a Word document, whose text is one part — a spreadsheet's text is spread across a shared-string table, sheets and styles. `exceljs` exists here as a writer; reading untrusted uploads with it is a new security surface taken on for convenience. |
---

## §3. Storage and parser architecture

### 3.1 The byte retrieval path

The platform's storage contract had no server-side read at all (`upload`, `getUrl`, `delete`). This phase adds
one, in the abstraction rather than beside it:

| Layer | File | What it does |
|---|---|---|
| Contract | `src/storage/i-storage.provider.ts` | `readObject(key, { maxBytes, timeoutMs })`, plus three typed failures: `StorageObjectMissingError`, `StorageObjectTooLargeError`, `StorageReadTimeoutError`. Bounds are clamped to `DEFAULT_OBJECT_READ_BYTES` (512 KiB) / `MAX_OBJECT_READ_BYTES` (4 MiB) and 5 s / 15 s. |
| Implementation | `src/storage/minio.provider.ts` | Same `sanitizeKey` every write path uses (traversal, null bytes, control characters, length), streams the object, refuses past the byte ceiling, destroys the stream in `finally`, classifies a missing key as missing rather than as unavailability. |
| Caller | `LetterSearchSourceService.attachmentContentRowsFor` + `extractOne` | The ONLY reader, and the only `select` in the adapter that names `storageKey`. |

**No temporary file is ever created, anywhere.** The bytes exist only in one returned `Buffer`, bounded by
512 KiB, released by the caller. There is no temp directory to configure, no temp path for a filename to steer,
and nothing to clean up on failure — which answers the brief's temporary-data section by removing the question
rather than by answering it.

### 3.2 Parser execution boundary

| Control | Value | Rationale |
|---|---|---|
| Raw byte ceiling | `MAX_ATTACHMENT_CONTENT_BYTES` = 512 KiB | The character ceiling below is 80 000, and UTF-8 Persian costs 2 bytes/char, so a document that could still fit is ≤ ~160 KB. 512 KiB refuses nothing the passage ceiling accepts. The same number is the bound handed to `readObject`, so an oversized object is refused **while it is still a stream**. |
| Extracted character ceiling | `MAX_ATTACHMENT_CONTENT_CHARS` = 80 000 | `MAX_ATTACHMENT_CONTENT_CHUNKS` × `LETTER_SEARCH_CHUNK_CHARS`; the spec pins the three constants together. |
| Passage ceiling | `MAX_ATTACHMENT_CONTENT_CHUNKS` = 40 | Enforced on the REAL window count, because near-bound lines can need more windows than `chars / bound`. |
| Wall clock | `ATTACHMENT_CONTENT_READ_TIMEOUT_MS` = 5 000 | Applies to the storage read, which is the only unbounded part; decoding is CPU work bounded by the byte ceiling. |
| Concurrency | sequential, one buffer at a time | A letter's attachments are extracted one after another, so the memory one call can make the process hold is one buffer, not one per attachment. |
| Executed code | none | No formula evaluation, no macro, no script, no embedded object, no archive traversal, no network. Nothing is *disabled* because nothing is *available*: the accepted formats are read as a decoded byte stream. |

**Measured:** a full-ceiling document (80 000 Persian characters / 160 000 bytes) decodes and normalizes well
inside the 250 ms bound the spec asserts, on the development workstation. That is a measurement of one machine,
not a promise about production.

### 3.3 Error taxonomy — every member reachable, every member tested

`unsupported_format`, `invalid_signature`, `mime_mismatch`, `size_limit_exceeded`, `passage_limit_exceeded`,
`malformed_document`, `encrypted_or_password_protected`, `storage_unavailable`, `parser_timeout`,
`extractor_internal_error`, `empty_document`.

They are members of a discriminated union (`AttachmentContentExtraction`), not a boolean, because the state this
phase must never lose is the difference between "here is the text" and "here is why there is none".
| `application/msword` (legacy OLE), `application/zip` | not extracted | No parser, and archive traversal is explicitly out of scope. |
| `image/png`, `image/jpeg`, `image/gif`, `image/webp` | not extracted | OCR is out of scope. Inventing text nobody authored is the one outcome a search index must not produce. |

For every one of those, the file-NAME family keeps working exactly as it did: an unsupported attachment is still
findable by its name and simply contributes no content passage — which the E2E asserts for both a PDF and a
binary-labelled text file.
---

## §4. Authorization contract — and the honest answer about the asymmetry

### 4.1 What the domain's own code says

This phase began by measuring whether the application distinguishes "may see an attachment's name" from "may read
its content". `correspondence-attachment.service.ts`:

| Operation | Authorization |
|---|---|
| `GET /correspondence/:id/attachments` (`listForLetter`) | `CorrespondenceService.visiblePredicateFor` → `visibleLetterWhere(scope)` |
| `GET /correspondence/attachments/:id/download` (`resolveDownloadFor`) | the **same** predicate, plus the relation |
| the new content passages | the same predicate, plus the relation, plus current extraction eligibility |

So in this domain **attachment download authorization is not weaker than letter visibility — it IS the letter's
own predicate.** A pure *permission* state of "filename visible, content not readable" therefore does not exist in
the product, and inventing one for the sake of a test would have been a new security rule the domain never had.

The real, testable state that expresses the same boundary is **content ineligibility**: a file whose NAME is
fully visible and searchable and whose CONTENT this phase cannot read — an unsupported type, a binary payload
wearing a text label, an over-limit file, an object that is gone. The E2E proves exactly that, twice:

* a PDF on a readable letter → its name answers, its bytes never do;
* a `text/plain`-labelled **binary** payload on a readable letter → its name answers, its bytes never do, **and no
  content passage exists at all** — the stronger statement, because there is nothing for a future authorization
  bug to authorize.

### 4.2 The content gate, re-derived on every search

A content candidate is eligible only when ALL of these hold:

1. the parent letter is visible to this actor **right now** (`activeVisibleLetterWhere` — the shared predicate plus
   `deletedAt: null`);
2. the attachment row still exists and its `letterId` equals the letter the passage names;
3. `attachmentContentEligibility({ mimeType, size })` still says the content is eligible — the SAME function the
   extractor uses, so the projection and the query cannot disagree;
4. the passage's index is inside the family ceiling (part of the id grammar, so an id naming window 400 parses to
   `null` and resolves to nothing);
5. the actor and the trusted request-context subject agree, and the context tenant equals the platform's actor
   tenant exactly.

Failure of any one of them is `continue`: no entry, no reason, no count difference.

### 4.3 Batched, never N+1

`authorize` costs **two statements per search**, whatever the number of matched passages: one `letter.findMany`
over the deduplicated parent ids, and one `letterAttachment.findMany` over the deduplicated attachment ids of
BOTH attachment families (chunked to the platform's own projection bound). No passage authorizes itself, and
nothing in the answer is derived from `SearchDocument`.

### 4.4 Fail-closed cases, all live and all proven

Missing parent letter · trashed parent letter · missing attachment row · attachment belonging to another letter ·
attachment whose type is no longer eligible · passage id that does not parse · index beyond the ceiling ·
context subject ≠ actor · tenant-less actor · actor tenant ≠ context tenant. A genuine database failure is **not**
caught: the platform classifies a throw as "this source contributed nothing" and logs it, which is the right
outcome for a read that could not be performed.

### 4.5 What a caller never receives

No extracted text, no storage key, no attachment id, no filename, no passage id in a public payload. The
authorization answer does echo the passage id the platform asked about — that is the contract's key and matching
relies on it — and the platform strips it; the card's `sourceId` and `navigation.href` are the LETTER's.

---

## §5. Extraction quality

| Requirement | Behaviour | Where it is pinned |
|---|---|---|
| Paragraph / record boundaries | Line breaks preserved; a newline is never collapsed away (a bug this phase's own spec caught — an early `\u0000-\u001f` strip removed `\n` and welded every document into one line) | `attachment-text-extraction.spec.ts` |
| CSV | Read as its own rows and cells; delimiters are DATA, no schema inferred, no formula evaluated | same |
| Persian orthography | ZWNJ, Arabic vs Persian yeh/kaf and Persian/Arabic digits pass through **unfolded** — folding is the query pipeline's job, applied once, to both sides | same |
| Mixed RTL/LTR + Latin identifiers | Preserved verbatim (`MAINT-1405`, `QWMZ7`) | same, and the E2E |
| Whitespace | NBSP / thin space / ideographic space families collapse to one space per line; BOM, C0/C1 controls and DEL are removed | same |
| Encodings | UTF-8 (with or without BOM) and UTF-16 in both byte orders when a BOM announces it. **cp1256 is refused** rather than decoded "best effort", because a wrong decode puts searchable mojibake into the index | same |
| Determinism | Pure function of the bytes: no clock, locale, config or randomness; identical bytes → identical text | same |
| Empty document | `empty_document`, its own reason — a valid file with nothing in it is not a failure | same |
| Over the limits | `size_limit_exceeded` / `passage_limit_exceeded` with **zero passages**. There is no code path that returns a prefix and calls it success | same |
| Malformed / truncated | `malformed_document` / `invalid_signature`, never a replacement-character string | same |
| Hidden or excluded content | Not applicable to these formats — they have no hidden subtrees, no headers/footers, no tracked changes, no comments and no embedded objects. That is part of why they were chosen. | §2.4 |
| Tombstoned text | n/a (plain text has no revision history) | — |

Known limitation, stated rather than hidden: **a legacy Windows-1256 Persian export produces no content passage**
(`malformed_document`), while its file name remains searchable.
---

## §6. Passage and Search architecture

### 6.1 Three families, one namespace, no changed id

| Family | Id | Meaning |
|---|---|---|
| body / metadata | `${letterId}#0..#119` | unchanged since phase 2 |
| file name | `${letterId}#a${attachmentId}` | unchanged since phase 3 |
| **content** | **`${letterId}#c${attachmentId}_${index}`** | new; one passage per window of extracted text |

The three are disjoint **by alphabet**, not by length: a body selector is 1–3 digits, a name selector begins `a`,
a content selector begins `c`. No parser can accept another family's id, so a misparse cannot happen by accident —
which matters because the adapter fails closed on an unparseable id and a misparse would silently drop an
authorization answer.

The index is part of the grammar: `index >= MAX_ATTACHMENT_CONTENT_CHUNKS` parses to `null`, because a row naming
window 400 is not a passage this module could have minted, and authorizing it as if it were would be inventing a
permission.

**Why no digest in the id.** A digest would change the id whenever the bytes changed — which sounds stricter and
is worse: the OLD ids would become underivable, so a replaced file could never be pruned. Identity stays
`(letter, attachment, window)`; a replacement is handled by the two mechanisms that can name what they remove: the
projection overwrites the windows it re-extracts, and the tail of a now-shorter extraction is pruned by index
AFTER the replacement is written.

### 6.2 Full lexical coverage

Every character of the extracted text lands in exactly one window (`planLetterSearchChunks`, reused from the body
family — one planner, not two), and every window is one projection row. Nothing truncates. The E2E proves it with
`XZQV9`, a token in the LAST line of a 120-row document: it is findable, so the index is not a prefix.

### 6.3 Semantic indexing

One `SearchDocument` row per window, so one vector per window, produced through the existing AI Gateway
abstraction. No change to the global similarity floor (`MIN_SEMANTIC_RESULT_SIMILARITY`) and no change to the
ranking weights: this phase adds rows to a namespace, not a new scoring opinion. A long document therefore needs
several embedding calls; that cost is stated here rather than hidden.

### 6.4 One card, by the existing mechanism

Every content passage returns `aggregateEntityId = letterId`, exactly as body and name passages do, so the
platform's existing composition collapses them. The E2E asserts a query matching the body, the file NAME and the
FILE CONTENT still returns exactly one card, and that `count` counts letters rather than passages.

### 6.5 Candidate fairness

A large attachment can occupy at most 40 windows; the candidate budgets (`LEXICAL_CANDIDATE_LIMIT` 120,
`SEMANTIC_CANDIDATE_LIMIT` 60, `MAX_MERGED_CANDIDATES` 150) are untouched. This phase makes no source-aware
selection and no speculative ranking change: the measured corpus is too small to justify either, and inventing one
would be a global behaviour change dressed as a local feature.

### 6.6 Snippets: deliberately metadata-only for content matches

A content-derived snippet would require either reading the bytes during a search (an extraction on the query
path, which this phase forbids) or reading `SearchDocument.searchText` back (an adapter with a Core handle and a
result built from the index — the shape of an authorization bug). Neither is acceptable, so a content match
returns the letter's own status/category/number as its snippet fields: the user sees WHICH letter matched, opens
it, and reads the attachment under the download route's own authorization. No extracted text ever enters a
response.
---

## §7. Lifecycle and consistency

| Event | What happens |
|---|---|
| Upload to a draft | `CorrespondenceAttachmentService.upload` commits the row, THEN calls `letterSearch.refresh`, which extracts the new file and projects its windows. Never inside the storage try-block: a search failure must not delete an object a committed row references. |
| Draft create / edit / send | Existing hooks call `refresh` → all three families rebuilt from the authoritative rows. |
| Restore from Trash | `refresh` (full rebuild) — never a re-use of old extracted text. |
| Trash (soft delete) | `discard` withdraws the body range, one name passage per attachment AND the full content range of every attachment. |
| Detach | `withdrawAttachmentPassages` withdraws that file's name passage and its whole content range — the one event where both families lose authority at once. |
| Transient storage failure | `prune: false`: the existing content projection is **left alone**. Destroying a valid projection because an object store hiccuped is the outcome the brief forbids. |
| Object missing / too large | `prune: true`: the content it described is no longer accessible, so the old passages go immediately. |
| Definitive extraction failure | `prune: true`: an unsupported type, a binary payload, an encrypted or empty document withdraws whatever the range holds. |
| Version change during extraction | The next refresh re-extracts and overwrites; the tail is pruned by index. No route in this module mutates a `LetterAttachment`, so an in-place byte swap can only come from the storage layer — and the opt-in deep reconciliation check detects it (§9). |

**Cross-database reality, stated plainly.** The letter and its attachment rows are authoritative in
`correspondence_db`; the projection is in `core_db."SearchDocument"`. There is no distributed transaction and this
phase does not pretend otherwise. The ordering everywhere is: commit the authoritative write → project → prune. A
crash between them leaves a stale cache entry, never a disclosure, because `authorize` re-reads the rows on every
search. Injecting a deliberate error into `SearchDocument` therefore degrades discoverability only.

**Extraction is never on the query path.** `authorize` reads rows; bytes are read only by the projection, the
backfill and the opt-in reconciliation pass.

---

## §8. Search quality results

Measured on the E2E corpus (synthetic fixtures, deterministic embedding provider):

| Case | Result |
|---|---|
| Phrase existing only inside the file (`QWMZ7`) | found — by the sender and by the recipient |
| Phrase in the LAST window (`XZQV9`) | found; one card; route `/home/correspondence/:id` |
| Body + file name + file content all matching | ONE card; `count` counts letters |
| Same-tenant stranger | nothing: no result, no count, no id, no passage id |
| Another tenant | nothing |
| Confidential letter, manager with `correspondence.manage` but not the confidential grant | nothing — while the participant finds it |
| File name of a PDF / of a binary-labelled text file | found (the name family is unchanged) |
| Content tokens inside those same files | not found, and no content row exists |
| Trashed letter | not found; after restore → found, with the same passage identities |
| Detached attachment | name and content ranges withdrawn |
| Repeated refresh | identical id set (idempotent) |

**Not claimed:** commercial-grade Persian *semantic* quality. The E2E's embedding provider is the deterministic
local seam the platform already uses, so what these numbers measure is lexical retrieval plus plumbing, not a
commercial model's recall.

---

## §9. Real E2E evidence

| Fact | Measured |
|---|---|
| Suite | `apps/api/test/correspondence-search-source.e2e-spec.ts` — real `CorrespondenceModule`, real source registration, real `GET /search` |
| Result | **57/57 passed**, 1 suite |
| PostgreSQL | 16.15 (`pgvector/pgvector:pg16`), container `aria-e2e-postgres-verify`, volume `aria-e2e-verify-pgdata`, `system_identifier = 7704644251246288933` — re-attested immediately before the run and equal to `E2E_PG_EXPECTED_SYSTEM_ID`, and not one of the forbidden ids |
| Vector column | `vector(1536)`; similarity operator `<=>`; embedding rows for content passages assert `hasEmbedding = true` |
| Object store | real MinIO `ariya-dev-minio` at `:19000`, bucket `aria-erp-dev` — the same test seam the previous phases used (a development bucket, **not** a production endpoint) |
| Storage fixture count | **67 objects before the run, 67 after** — the suite's own scoped cleanup removed every object it wrote |
| Scoped DB cleanup | `correspondence_db`: 0 letters, 0 attachments; `core_db`: 0 `TrashItem` rows after the run |
| Pre-existing residue, NOT from this run | 22 `SearchDocument` rows whose letters are gone, all from `correspondence.e2e-spec.ts` (the module's own HTTP suite, whose teardown does not know about the Search source). They are inert — `authorize` finds no parent — and are reported rather than deleted, because they belong to another suite's fixture scope. |
| Corpus size | 6 letters this phase (content, binary-boundary, PDF-boundary, confidential, detach-draft, plus the phase-3 fixtures), 5 uploaded files, 3 content-indexed |
| Deterministic embedding seam | `OPENAI_BASE_URL` → a local server that returns a deterministic 1536-dimension vector; the production provider adapter still builds the request, asserts the width and classifies failures |

**Execution plan at this volume:** with a handful of rows PostgreSQL uses a sequential scan and the suite says so.
No index-usage claim is made here, and none could be: production-scale plan behaviour is untested by this corpus.
---

## §10. Tests and gates — exact commands, exact counts

All commands are run from `apps/api`. `npx` is unusable on this workstation (PowerShell execution policy blocks
`npx.ps1`), so the local binaries are invoked through `node` directly — the same executables the npm scripts run.

| # | Gate | Command | Result |
|---|---|---|---|
| 1 | Extractor unit (all formats, encodings, limits, malformed input, determinism, Persian) | `node --experimental-vm-modules ../../node_modules/jest/bin/jest.js src/modules/correspondence/attachment-text-extraction.spec.ts --runInBand` | **23/23 pass**, 1 suite |
| 2 | Passage identity, all three families | `… jest.js src/modules/correspondence/letter-search-passages.spec.ts --runInBand` | pass (in the suite below) |
| 3 | Storage read contract | `… jest.js src/storage/minio.provider.spec.ts --runInBand` | **16/16 pass**, 1 suite |
| 4 | All correspondence + storage unit suites | `… jest.js src/storage src/modules/correspondence --runInBand` | **15 suites, 315/315 tests pass** |
| 5 | Real PostgreSQL + pgvector + MinIO + HTTP E2E | `… jest.js --config ./jest-e2e.json --runInBand test/correspondence-search-source.e2e-spec.ts` | **57/57 pass**, 1 suite |
| 6 | Backend typecheck | `node ../../node_modules/typescript/bin/tsc --noEmit -p tsconfig.json` | **exit 0, no output** |
| 7 | Test-file typecheck | `node ../../node_modules/typescript/bin/tsc --noEmit --strict --esModuleInterop --skipLibCheck --experimentalDecorators --emitDecoratorMetadata --target ES2021 --module commonjs --moduleResolution node --resolveJsonModule --types node,jest test/correspondence-search-source.e2e-spec.ts` | **exit 0** |
| 8 | Script typecheck (tsconfig excludes `scripts/`) | same invocation with `scripts/reconcile-correspondence-letter-search.ts src/modules/correspondence/letter-search-backfill.cli.ts` | **exit 0** |
| 9 | ESLint on every changed file | `node ../../node_modules/eslint/bin/eslint.js <12 files>` | **exit 0** |
| 10 | Prettier check on every changed file | `node ../../node_modules/prettier/bin/prettier.cjs --check <12 files>` | **exit 0** — "All matched files use Prettier code style!" |
| 11 | Whitespace check | `git diff --check` over the changed paths | **exit 0** |
| 12 | Migration / build validation | Not applicable: **no migration and no schema change** in this phase. `prisma migrate deploy` ran twice as part of the E2E harness's own global setup and reported "No pending migrations to apply" for all nine owners. |

Note on gate 10: an earlier `--check` run in this shell reported eight files as unformatted. Running Prettier's
`--write` on exactly those files and re-checking gives exit 0, and the resulting `git diff` was inspected hunk by
hunk: every hunk lies inside a region this phase wrote (verified with `git diff -U0 … | Select-String '^@@'`).
The earlier "false warn" the previous phase recorded was a shell-quoting artefact; with the file list passed
directly to the binary the check is trustworthy, and it is trustworthy here.

---

## §11. Changed and committed files

Exact `git diff --numstat` against the baseline, for the tracked files this phase changed:

| Group | Files | Δ |
|---|---|---|
| Extraction / parser | `attachment-text-extraction.ts` (new, 481 lines), `attachment-text-extraction.spec.ts` (new, 297 lines) | new |
| Storage read | `i-storage.provider.ts` +89, `minio.provider.ts` +189/−8, `minio.provider.spec.ts` +135/−13 | +413 / −21 |
| Passage identity | `letter-search-passages.ts` +171/−1, `letter-search-passages.spec.ts` +92 | +263 / −1 |
| Adapter integration | `letter-search-source.service.ts` +582/−39, `letter-search-source.service.spec.ts` +393/−14 | +975 / −53 |
| Operations | `letter-search-backfill.cli.ts` +38/−12, `scripts/reconcile-correspondence-letter-search.ts` +205/−4 | +243 / −16 |
| E2E | `test/correspondence-search-source.e2e-spec.ts` +436/−5 | +436 / −5 |
| Documentation | this report (new) | new |

**Total on tracked files: +2330 / −96 across 10 files, plus 2 new source/spec files and this report.**

**Preserved, uncommitted, and deliberately untouched.** The working tree carries a very large amount of
pre-existing work from other phases (`app.module.ts`, `prisma/core/schema.prisma`, the Signature feature, the Trash
UI, and several hundred other paths). None of it is staged, none of it is formatted, and none of it is mentioned in
the commit. The commit contains only the files above — the ones whose entire diff belongs to this phase.

**What was deliberately NOT touched, though it was tempting:**

* `correspondence-attachment.service.ts` — its upload and detach hooks already called `refresh` and
  `withdrawAttachmentPassages`, so the new families arrived through the existing calls. No edit was needed, and
  none was made.
* `correspondence.module.ts` — the storage binding was already imported for the module's own attachments.
* `correspondence.service.ts` — the restore path already rebuilds through `refresh`.
* `src/search/**` and `src/platform/search-source/**` — untouched, which is the point: this phase adds rows to an
  existing namespace and changes no platform rule.
---

## §12. Explicitly not claimed

* **No OCR.** No image is read, no page is transcribed, no pixel is interpreted. A scanned PDF contributes a file
  name and nothing else.
* **No scanned-document recognition.** Nothing here detects or extracts a text layer from an image.
* **No support for formats that were not selected and tested.** PDF, DOCX, XLSX, XLS, DOC, ZIP and the four image
  types contribute a NAME passage and no content. "The route accepts a `.pdf`" must not be read as "the product can
  search inside one".
* **No archive traversal and no embedded-file extraction** — of any kind, in any format, including the container
  the `.docx`/`.xlsx` family would need.
* **No commercial embedding quality.** The E2E's provider is the deterministic local seam. Lexical behaviour and
  plumbing are what was measured.
* **No production-scale vector performance.** The corpus is a handful of rows; PostgreSQL used a sequential scan,
  so no index-usage or latency claim is made.
* **No cross-database atomicity.** `correspondence_db` and `core_db` have no distributed transaction here, and §7
  says so rather than implying otherwise.
* **No production deployment and no operational backfill.** The backfill was exercised in tests; no
  environment-wide run was performed, which the brief explicitly forbids.
* **No physical-erasure guarantee from backups.** "Withdrawn" means removed from `SearchDocument` by the platform's
  delete path. Whether that row survives in a database backup, and for how long, is a property of a backup policy
  this phase did not measure — and therefore does not claim.
* **No in-place byte-change detection at query time.** An object swapped in the bucket while keeping the same
  `mimeType` and `size` cannot be noticed by an authorization-time column check; it is detectable only by the
---

## §13. Operational commands

All from `apps/api`. On this workstation `npx`/`.ps1` shims are blocked by the execution policy, so the local
binaries are invoked through `node` directly; you may substitute `npm test --` / `npm run test:e2e --` where your
shell permits it.

```bash
# --- focused parser tests -------------------------------------------------
node --experimental-vm-modules ../../node_modules/jest/bin/jest.js \
  src/modules/correspondence/attachment-text-extraction.spec.ts --runInBand
node --experimental-vm-modules ../../node_modules/jest/bin/jest.js \
  src/storage/minio.provider.spec.ts --runInBand

# --- focused content-search tests ----------------------------------------
node --experimental-vm-modules ../../node_modules/jest/bin/jest.js \
  src/modules/correspondence --runInBand

# --- the real attachment-content E2E (PostgreSQL + pgvector + MinIO + HTTP)
node --experimental-vm-modules ../../node_modules/jest/bin/jest.js \
  --config ./jest-e2e.json --runInBand test/correspondence-search-source.e2e-spec.ts
```

### Backfill (operator-run, bounded, idempotent)

```bash
# 1. dry run FIRST: counts, no file read, no provider call
npm run search:backfill:correspondence -- --tenant=<uuid> --dry-run
#    -> "N attachment(s) eligible for content extraction"

# 2. bounded batches, repeated until it reports completed=true
npm run search:backfill:correspondence -- --tenant=<uuid> --batch=25 --max=250
#    -> "content: A file(s) content-indexed, B not extracted"

# 3. metadata / body / file-name repair only (object store unreachable from here)
npm run search:backfill:correspondence -- --tenant=<uuid> --no-content
```

### Reconciliation (read-only)

```bash
npm run search:reconcile:correspondence -- --tenant=<uuid>
#    exit 0 = reconciles, 2 = findings, 1 = the check itself could not run

# opt-in deep check: re-reads up to --max eligible files and compares the window count they would produce with
# what is indexed. No filename, no text, no key and no signed URL is printed.
npm run search:reconcile:correspondence -- --tenant=<uuid> --content --max=25
```

Content-family findings: `content passage for detached file`, `content indexed for ineligible file`,
`content passage gap`, `content drift (window count)`, `content indexed but unextractable` — plus the existing
`invalid passage identity` for an id outside the family grammar.

### Parser version and reprocessing

There is **no parser-version marker to track**, and that is a deliberate simplification of the brief's requirement
rather than an oversight: the "parser" is the runtime's `TextDecoder` plus this repository's own normalization, so a
version arrives with the Node runtime rather than with a package. The honest reprocessing path is:

1. `search:reconcile:correspondence --content` to see how much has drifted;
2. `search:backfill:correspondence` to rewrite it — same extractor, same windows, same ids, so the replacement is
   an idempotent upsert and the tail is pruned;
3. re-run the reconciliation check and confirm `NONE`.

When a future phase adds a real document parser, the same three steps apply and a parser-version column becomes
the honest addition; until then a version marker would be a stamp nothing could act on.

### MANDATORY before any write-capable E2E run

1. `docker inspect -f '{{.Id}} {{range .Mounts}}{{.Name}} {{end}}' aria-e2e-postgres-verify` — confirm the
   container identity and its volume.
2. `docker exec aria-e2e-postgres-verify psql -U aria_user -d postgres -tAc "SELECT system_identifier::text FROM
   pg_control_system()"` — must equal `E2E_PG_EXPECTED_SYSTEM_ID` and must not appear in
   `E2E_PG_FORBIDDEN_SYSTEM_IDS`. **Re-read it every run; never reuse a previously reported value.**
3. Confirm every `*_DATABASE_URL` in `.env.e2e` points at `localhost:5545`, and that `MINIO_HOST`/`MINIO_PORT` name
   the isolated test bucket rather than a production endpoint.
4. Count the bucket's objects before and after:
   `docker exec ariya-dev-minio sh -c 'find /bitnami/minio/data -type f | grep -v "\.minio\.sys" | wc -l'`. A
   mismatch means the suite's scoped cleanup did not finish.
5. Keep automatic Trash purge disabled.
  opt-in deep reconciliation pass (§13) or by the next projection. Nothing in this module can mutate an attachment
  in place, so this requires storage-level interference — stated, not hidden.
* **No change to any other source's behaviour, to the global semantic floor, or to the ranking weights.**
---

## §14. Git and cleanup

* **Branch:** `ui-redesign`. The commit is the only new one; every earlier commit named in the phase brief
  (`aa9e9f6`, `4355704`, `8d3d51f`, `71cc1a0`, `7b335d4`, `25ff8d0`, `d68d7e3`) is present and reachable, and none
  of them was amended, rebased, reset or force-pushed.
* **Commit hash:** deliberately not written here. This report is part of the commit, so a hash quoted inside it
  would describe the parent commit rather than the one that contains the report. `git log --oneline -1` names it.
* **Scope:** 13 files — 2 new source/spec files, 10 tracked files changed, this report. `git add .`, `git add -A`,
  `git commit -a`, `git reset --hard` and `git clean` were **not** used; staging was by explicit path, and
  `git diff --cached --stat` was reviewed before committing.
* **Preserved:** the entire pre-existing working tree (~900 paths from other phases). Untouched, unstaged,
  unformatted.
* **Temporary artefacts created by this phase, outside the repository commit:** `.tmp-4-*.log`, `.tmp-4-*.err.log`
  (gate transcripts), `.tmp-4-safety.sql`, `.tmp-4-safety-core.sql`, `.tmp-4-oprhan.sql` (read-only attestation
  queries). They are not in the commit; they are kept beside the previous phases' logs so the run can be audited,
  and they contain no letter content, no filename and no storage key.
* **Database / object-storage fixture cleanup, verified after the final run:**
  * MinIO bucket object count: **67 before, 67 after** — every object this phase uploaded was deleted by the
    suite's own teardown, which now also covers the files this phase added.
  * `correspondence_db`: **0** letters, **0** attachments (the whole fixture set, including every letter this
    phase created).
  * `core_db`: **0** `TrashItem` rows from this phase; 22 orphan `SearchDocument` rows that predate it and belong
    to another suite's fixtures (reported in §9, deliberately not deleted).
  * The development cluster (`ariya-dev-postgres`, port 15433) and the `aria-erp-postgres` cluster (port 5433)
    were never contacted.
* **Final state:** the working tree contains this phase's changes plus the pre-existing work; nothing of this
  phase is left uncommitted.

---

## §15. Completion criterion — checked one by one

| # | Requirement | Status |
|---|---|---|
| 1 | At least one genuinely accepted format selected and safely extracted | `text/plain` + `text/csv`, accepted by the route's own allowlist, decoded with no new dependency |
| 2 | Bytes retrieved through the real authoritative storage service | `IStorageProvider.readObject` → real MinIO; the E2E reads through it |
| 3 | Bounded, non-executing parser path | byte/character/passage ceilings, 5 s read budget, sequential, nothing executed |
| 4 | A distinctive phrase inside a file finds its parent letter through real `GET /search` | `QWMZ7` — sender and recipient |
| 5 | A late-file phrase is lexically searchable | `XZQV9` in the LAST line of a 120-row document |
| 6 | Content search requires current parent-letter AND attachment-content authorization | §4.2, §4.4 |
| 7 | Filename visibility alone cannot grant content-search visibility | E2E "THE BOUNDARY": PDF and binary-labelled text — names answer, content does not, and no content row exists |
| 8 | Other tenants / unauthorized callers get nothing — no result, snippet, count, facet or pagination signal | asserted on the serialized response |
| 9 | Multiple content passages and multiple attachments collapse to one card | asserted; `count` counts letters |
| 10 | Rename / replacement / detach / delete / restore / stale-version handling correct | §7; detach and restore asserted in the E2E, replacement by the tail-prune rule plus the deep check |
| 11 | Unsupported, encrypted, malformed and oversized content handled without false indexing claims | §3.3, §5 |
| 12 | Existing metadata, body and filename search intact | all phase-1/2/3 tests still pass (315 unit + 57 E2E) |
| 13 | Backfill and reconciliation understand the new family | §10 gate 4, §13 commands, new findings in the script |
| 14 | Real PostgreSQL + pgvector + isolated storage HTTP E2E proves the production path | 57/57 |
| 15 | Regression and static gates pass, or a baseline blocker is documented precisely | §10 — every gate green; no independent blocker found |
| 16 | All implementation changes committed without unrelated work | §14 |
| 17 | The COMMITTED version, not merely the working tree, contains the implementation | staging by explicit path, `git diff --cached` reviewed; the E2E was re-run against the Prettier-formatted bytes that were then committed |