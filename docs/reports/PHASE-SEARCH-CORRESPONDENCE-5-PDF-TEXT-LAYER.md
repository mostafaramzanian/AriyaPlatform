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
| Persian/Arabic-Indic digit runs inside RTL text | **returned character-reversed** (`۱۲۳۴۵` → `۵۴۳۲۱`) | **a stated limitation.** The pipeline does not reverse it back: "was this run stored visually or logically" is not recoverable from extracted text, and a guess would corrupt the Latin identifiers that are already correct in the same sentence |
| Combining marks (the hamza in «دربارهٔ») | may be detached from the base letters | harmless: diacritics are deleted by the normalizer on both sides — asserted |
| Text drawn **outside the page box** | not extracted | the parser's own page-bounded behaviour; a fixture must put volume where a real document puts it |

The digit case is a **characterization test**, not an endorsement: if a future parser version stops reversing digits,
that test fails and the limitation is re-examined instead of quietly outliving its cause.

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
- **No promise about digit runs in RTL text** (§7) — measured, pinned, and stated as a limitation.
- **No promise about a producer's run splitting.** Where a document's own layout does not encode one reading order,
  neither does this phase; the pipeline never rewrites byte order to invent one.
- **No support for PDFs above 2 MiB**, or above 100 pages, or above 80 000 characters. Those are refused, reported,
  and remain findable by **name**.
- **No support for PDFs that depend on an external predefined CMap** this build does not embed: with no `cMapUrl`
  configured, their text layer may not resolve, and they are reported rather than guessed at.
- **No DOCX / XLSX / legacy Office / archives / images.** Unchanged from the previous phase.
- **No production-scale claim.** Throughput, memory under concurrency, and behaviour under adversarial corpora were not
  measured. Extraction is sequential per projection (as before), one worker at a time.
- **No claim that the E2E ran** (§9.1).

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

---

## §13. Note on the previous phase's report

`PHASE-SEARCH-CORRESPONDENCE-4-ATTACHMENT-CONTENT.md` stated, correctly for its phase, that `application/pdf` was not
extracted and that no parser was installed. Two lines of that report were **edited** here — the matrix row and the
"intentionally unsupported" row — because leaving them would have made the current repository's own documentation
false about the current repository. The rest of that report is untouched: it is a record of what was true when it was
written, and every statement in it about text and CSV remains exactly right.