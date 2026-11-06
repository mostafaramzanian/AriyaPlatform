# PHASE SEARCH-CORRESPONDENCE-6 — standard DOCX text extraction into the `#c` passage family

**Status: DONE, with the real-stack acceptance EXECUTED and PASSING (60/60).**

A standard `.docx` attachment now contributes its **document text** to Correspondence Search. The phrase that sits in the
**last cell of the last row of the last table** of a letter is findable through the real `GET /search`; text a reader
cannot see — hidden runs, wholly hidden paragraphs, tracked deletions, comments, field instructions, text boxes, headers,
footnotes and embedded objects — is not in the index at all.

---

## §1. What the phase was asked to prove, and how each claim is proven

| Claim | Evidence |
|---|---|
| A phrase in the **last cell of the last table** is findable | `docx-wordprocessingml.spec.ts` — "finds the phrase in the LAST cell of the LAST table"; `docx-text-extraction.spec.ts` — "returns the phrase from the LAST cell of the LAST table"; **E2E** — "FINDS a token from the LAST CELL of the LAST TABLE of a real DOCX" (real MinIO, real worker, real `GET /search`) |
| Comments are not indexed | The comment BODY lives in `word/comments.xml`, which is **never inflated**: the reader's allowlist is exactly three parts. The anchor's marks (`w:commentRangeStart`/`End`, `w:commentReference`) are suppressed, and the token appears in no index row and in no search result. |
| Tracked-deleted revisions are not indexed | `w:del`, `w:delText`, `w:delInstrText`, `w:moveFrom` are suppressed subtrees; asserted in the reader spec, the entry-point spec and the E2E. |
| Hidden runs are not indexed | `w:vanish` in a run's `w:rPr` marks that run hidden *before its text arrives* (the schema puts `w:rPr` first); `w:vanish` in the paragraph MARK's `w:rPr` hides the whole paragraph. |
| Embedded files are not indexed | `word/embeddings/oleObject1.bin` is a REAL part with REAL text in the fixture and is never inflated; `w:object`, `w:pict`, `w:drawing` and `w:txbxContent` are suppressed. |
| Hostile packages are refused by name | A handwritten central-directory reader with declared byte, entry, ratio, element, character, heap and wall-clock ceilings; a DTD- and entity-free XML parser; a killable worker thread. |
| Lifecycle, backfill, reconciliation | Everything flows through the phase-4/5 machinery unchanged: one `#c` passage per 2 000-character window, at most 40 per attachment, withdrawn on trash and detach, rebuilt on restore. |

---

## §2. The five files, and why there are five

| File | Role | Runs in |
|---|---|---|
| `docx-extraction-contract.ts` | the closed failure vocabulary, the ceilings, `isDocxMimeType`, the result union. **Zero imports** | both |
| `docx-ooxml-package.ts` | the ZIP/OPC reader: central directory, entry policy, `[Content_Types].xml`, `_rels/.rels`, main-part resolution | worker |
| `docx-wordprocessingml.ts` | the document walker: paragraphs, tables, cell/row layout, the hidden/deleted/comment policy | worker |
| `docx-text-extraction.worker.ts` | the thread that hosts the two readers; one reply, no output, nine integers of input | worker |
| `docx-text-extraction.ts` | the entry point: cheap refusals, the spawn, the wall-clock budget that terminates, reply validation | application |

The contract has no imports at all so that the worker can load the vocabulary and the limits **without** loading the
entry point, which pulls in `node:worker_threads`, `node:fs` and the worker-resolution logic. That is what keeps
`require('node:worker_threads')` out of a thread that is only allowed to read one buffer.

---

## §3. Why the ZIP layer is handwritten, and why `saxes`

`jszip` and `unzipper` are both already in this repository's dependency tree (through `docx` and `exceljs`) and **neither
was used**:

- **Neither enforces a decompression bound.** `jszip` inflates an entry whole. This phase needs the runtime itself to
  stop, and `node:zlib`'s `inflateRawSync(buffer, { maxOutputLength })` does exactly that — it throws
  `ERR_BUFFER_TOO_LARGE` instead of allocating.
- **Neither reports what the policy needs.** Entry names, methods, declared sizes, expansion ratios and CRCs all have to
  be judged **before** inflation, and the only place those facts exist is the central directory — which therefore has to
  be read anyway.
- **Both are writers' transitive dependencies.** Reading attacker-supplied archives with a writer's own archive stack is
  the accidental exposure this phase's dependency policy forbids.

`saxes@5.0.1` **is** used, and is now declared as a direct dependency of `apps/api` (`package.json` and the lock's
`apps/api` entry) rather than borrowed from `jsdom`'s tree. It has no DTD processing and no entity definitions — a
`<!DOCTYPE>` is an event this phase refuses, and an `&entity;` reference is an error unless it is one of the five XML
predefined entities or a numeric character reference — it cannot reach a filesystem or a network, and it is a real SAX
state machine rather than a pattern that hopes the input is XML. `xmlns: false` is deliberate: names arrive exactly as
---

## §4. The extraction policy, stated as a contract

```
a paragraph                   -> text + newline
a row of two cells            -> left | right + newline
a cell with two paragraphs    -> first second | next
a nested table inside a cell  -> flattened into that cell, in place
```

`|` is the separator because concatenating cells turns `Cell A` and `Cell B` into `CellACellB` — one word nobody wrote,
and a false positive nothing can explain. ` | ` survives the shared normalizer as a separator, so `A` and `B` stay two
tokens.

**INCLUDED:** `w:p`, `w:t`, `w:tab` (as one space — but **not** the `w:tab` inside `w:pPr/w:tabs`, which is a tab STOP
definition), `w:br`/`w:cr` (as a newline), `w:noBreakHyphen` (as `-`), the text inside `w:ins`, `w:moveTo` and
`w:hyperlink`, and `w:tbl`/`w:tr`/`w:tc`.

**EXCLUDED, by name, as suppressed subtrees:** `w:del`, `w:delText`, `w:delInstrText`, `w:moveFrom`, `w:cellDel`,
`w:instrText`, `w:fldData`, `w:drawing`, `w:pict`, `w:txbxContent`, `w:object`, `mc:AlternateContent`, `w:altChunk`,
`w:rPrChange`, `w:pPrChange`, `w:rt`, `w:commentReference`, `w:commentRangeStart`, `w:commentRangeEnd`, `w:annotationRef`,
`w:footnoteReference`, `w:endnoteReference`, `w:separator`, `w:continuationSeparator`, `w:softHyphen`.

**NOT DONE HERE, ON PURPOSE:** no ZWNJ removal, no yeh/kaf folding, no digit mapping, no bidi reordering, no whitespace
collapsing. Those belong to the extractor's shared normalizer and then to the Search pipeline, applied once to both the
indexed text and the query. A second implementation here would be a second answer to "what is a word". WordprocessingML
stores text in **logical** order — unlike a PDF's content stream — so there is nothing to reverse, and this phase performs
no directional correction at all.

A hidden RUN and a hidden PARAGRAPH MARK are both honoured, and the second is the less obvious decision: Word writes both
`w:vanish`es when a user hides a paragraph, so honouring only the run would half-index a hidden paragraph. A false
exclusion loses one search result; a false inclusion makes retracted or internal text findable.
---

## §5. The ceilings, each with a reason

| Bound | Value | Why this value |
|---|---|---|
| `MAX_DOCX_CONTENT_BYTES` | 3 MiB | Between the PDF's 2 MiB and `MAX_OBJECT_READ_BYTES` (4 MiB), so this phase can never be the reason a process holds an object the storage contract forbids. |
| `MAX_TEXT_CHARS` | 80 000 | **A restatement** of `MAX_ATTACHMENT_CONTENT_CHARS`, pinned by spec: "one document" must mean one thing to the passage planner whichever format it came from. |
| `DOCX_MAX_PASSAGES` | 40 | `MAX_ATTACHMENT_CONTENT_CHUNKS`, restated so the contract stays dependency-free and pinned by spec against the real constant. |
| `MAX_ENTRIES` | 512 | A Word letter's package holds about a dozen parts; 512 is two orders of magnitude of headroom, and the directory (46 bytes plus a name per entry) is walked without allocating anything proportional to the file. |
| `MAX_ENTRY_UNCOMPRESSED_BYTES` | 2 MiB | The bound that makes a decompression bomb cost a table read. |
| `MAX_INFLATED_BYTES` | 4 MiB | Totals ONLY the parts actually inflated, so entries the phase never reads cannot refuse a legitimate document. |
| `MAX_COMPRESSION_RATIO` | 200 | Measured: `[Content_Types].xml`, the most repetitive part of a real package, compresses to about 20. 200 refuses four-orders-of-magnitude bomb shapes and nothing a real producer writes. |
| `MAX_XML_ELEMENTS` | 400 000 | About 60 000 paragraphs' worth. It exists for a document with NO text and an enormous number of empty elements. |
| `PARSE_TIMEOUT_MS` | 8 000 | Worker start-up costs a few hundred milliseconds here and a text-bearing `word/document.xml` walks well under a tenth of a second; the budget sits an order of magnitude above the measured cost, and on expiry the worker is **terminated**. |
| `WORKER_HEAP_MB` / young | 256 / 32 | A reader walking untrusted structure must fail at a declared ceiling instead of following the machine's. |

---

## §6. The 17 failure codes, and the four that are not one-to-one

`docx_encrypted`, `docx_ole_container`, `docx_macro_enabled`, `docx_type_conflict`, `docx_signature_missing`,
`docx_size_limit_exceeded`, `docx_package_invalid`, `docx_entry_rejected`, `docx_unsupported_feature`,
`docx_part_missing`, `docx_content_type_invalid`, `docx_xml_invalid`, `docx_limit_exceeded`, `docx_no_text`,
`docx_parser_timeout`, `docx_parser_resource_limit`, `docx_parser_internal_error`.

`DOCX_FAILURE_SKIP_REASONS` is the **one** place a machine code becomes an operator reason, and it is a **total** map, so
adding a code without deciding what an operator should see is a compile error rather than a silent `undefined` in a log
line. Four mappings are not one-to-one:

- `docx_parser_timeout` and `docx_parser_resource_limit` describe the **attempt**, not the file → the **transient** set,
  so a budget that expired on a loaded machine never withdraws a projection that is still correct.
- `docx_ole_container` → `encrypted_or_password_protected`, because a legacy `.doc` and a password-protected package are
  **the same bytes**; reporting them as one reason is honest — this phase can tell the file is one of the two and cannot
  tell which without a key it does not hold.
- `docx_size_limit_exceeded` → the shared `size_limit_exceeded`, and `docx_limit_exceeded` → `passage_limit_exceeded`, so
  an operator sees one reason for "too big" and one for "too much text", whatever the format.

`isDefinitiveExtractionFailure` in `letter-search-source.service.ts` classifies nine DOCX reasons as **definitive** (a
property of the FILE, so a stale passage must go) and the three attempt-level ones as **transient**. That split is the one
place a wrong answer deletes evidence that was still correct, so it is asserted next to the vocabulary rather than only
documented here.
the document spells them, which is what the extraction policy is written in terms of.
---

## §7. The gate results, as numbers

| Gate | Command | Result |
|---|---|---|
| TypeScript, strict | `tsc --noEmit -p apps/api/tsconfig.json` | **0 errors** |
| ESLint | `eslint` over every new and changed file | **0 problems** |
| Prettier | `prettier --check` over the same set | **clean** |
| Unit — the whole correspondence module | `jest src/modules/correspondence` | **436 passed, 0 failed** |
| Package reader spec | `jest docx-ooxml-package.spec.ts` | **35 passed** |
| Document reader spec | `jest docx-wordprocessingml.spec.ts` | **36 passed** |
| Entry point spec (through the real worker) | `jest docx-text-extraction.spec.ts` | **27 passed** |
| Extraction integration | `jest attachment-text-extraction.spec.ts` | **37 passed** |
| **Real-stack E2E, the WHOLE suite** | `jest --config jest-e2e.json test/correspondence-search-source.e2e-spec.ts` | **60 passed, 0 failed** |

The E2E's two new tests are the phase's acceptance and its policy half:

```
PASS  FINDS a token from the LAST CELL of the LAST TABLE of a real DOCX, and never the hidden ones
PASS  refuses a macro-enabled DOCX package by name, and still indexes the file name
```

### §7.1 The environment, attested before anything was written

| Fact | Value read in this session |
|---|---|
| PostgreSQL container | `aria-e2e-postgres-verify`, `127.0.0.1:5545->5432`, up |
| live `system_identifier` | `7704644251246288933` — **equals** `E2E_PG_EXPECTED_SYSTEM_ID`, **not** in `E2E_PG_FORBIDDEN_SYSTEM_IDS` |
| object storage | **its own** container `aria-e2e-minio-docx6` on `127.0.0.1:19100`, volume `aria-e2e-minio-docx6-data`, bucket `aria-e2e-docx6` — **not** the development MinIO at `:19000`, which `.env.e2e` names |
| the forbidden targets | `ariya-dev-postgres` (`:15433`), `aria-erp-postgres` (`:5433`) and `ariya-dev-minio` (`:19000`) were never contacted |
| the harness | `db:migrate` walked all owner databases, `db:seed` ran under the existing allowlists, teardown left the data for inspection as it always does |

The `.env.e2e` overrides were passed **in the process environment** (`MINIO_HOST`, `MINIO_PORT`, `MINIO_ENDPOINT`,
`MINIO_PUBLIC_URL`, `MINIO_ACCESS_KEY`, `MINIO_SECRET_KEY`, `MINIO_BUCKET`, `E2E_PG_EXPECTED_SYSTEM_ID`), which wins over
`dotenv.config()`.

### §7.2 What the E2E actually printed — the index, not just the answer

The decisive assertion reads the projection back out of the real `SearchDocument` rows. The indexed text of the canonical
fixture's `#c` passages was:

```
vazirmatnletteropening3341 میخواهم و میخواهم peyvandlinkdisplay1170 متن دارای نظر 1
karimanfirstrowcell5512 1100 دوم 2200 miyanepeyvastparagraph8802
بیرونی بیرونی دو درونی یک درونی دو درونی سه axiomlastcelltarget7731
```

Every visible thing is there — the opening paragraph, the ZWNJ phrase, the hyperlink's DISPLAY text, the comment-anchored
sentence, the field's cached RESULT (`1`), both tables, and the last cell of the innermost table. Every excluded thing is
absent: `zahirnahiddenrun4417`, `zahirnaparagraph6620`, `hadfshodedeleted9022`, `nazarecommenttoken3345`,
`mergefieldinternalonly7788`, `jabematnitextbox2201`, `sarsafheheader6612`, `payannevisefootnote4490`,
`zamimeobjectembedded5560` and `hidden-link-target-9988` appear nowhere.

**Two lessons the run itself produced**, both now pinned in the test:

1. The projection stores the text the SEARCH pipeline matches against — lower-cased, Persian digits folded. A raw sentinel
   can never match it, so both sides of every comparison are now `normalizeForQuery(...)`.
2. That correction made the **negative** assertions meaningful too. Comparing a raw upper-case token against a lower-cased
   index would have made every "is absent" check pass vacuously — a test that looks like evidence and is not. The spec now
   also asserts that each normalized hidden token is longer than eight characters, so a check that could not fail is a
   check that fails the suite.
---

## §8. The tests, and what each one is designed to catch

**`docx-ooxml-package.spec.ts` (35).** A valid package read; a STORED package; a document part resolved from its
relationship rather than from a hard-coded name; a directory entry skipped; and then one test per refusal — OLE, not-a-ZIP,
size, ZIP64, multi-disk, a lying end record, no end record, traversal, absolute path, duplicate, case-only duplicate,
oversized entry, entry ceiling, unknown method, encrypted entry, a wrong CRC, a local header that disagrees with the
directory, a VBA part, a macro-enabled content type, a missing content-type map, missing relationships, no document
relationship, TWO document relationships, an external document relationship, a wrong main content type, a relationship to
an absent part, malformed content-type XML, a duplicated `Override`, a DTD in the relationships part — plus a measurement
that `inflatedBytes` equals exactly the three parts that are read, with an incompressible 5 000-byte part in the package
proving it was never opened.

Every hostile fixture is **built by the fixture writer** or patched in **one** field of a valid package, so the case under
test is the only difference from a package that reads successfully.

**`docx-wordprocessingml.spec.ts` (36).** The canonical document's text asserted **literally** (not by substring); the
last cell of the last table present **and in the final line**; the structural counts; nine negative tokens; four positive
tokens; ZWNJ preserved; determinism; and then the layout contract — `|` joining, cell-internal paragraph joining, nested
flattening, empty-paragraph dropping, tab-as-space **versus** tab-stop-definition, break-as-newline, `w:ins`/`w:moveTo`
kept, `w:moveFrom`/`mc:AlternateContent` dropped, `w:vanish val="false"` respected as VISIBLE, a visible run after a hidden
one. Then the refusals: hidden-only → `docx_no_text`, deleted-only → `docx_no_text`, character ceiling, element ceiling,
DTD, CDATA, UTF-16, unbalanced markup.

**`docx-text-extraction.spec.ts` (27).** The contract pins (`MAX_TEXT_CHARS` equal to the shared ceiling; the byte ceiling
between the PDF's and the storage bound; the passage arithmetic; the closed vocabulary and its guard). Then every case
goes **through `new Worker`**, exactly as production does: the canonical text, the last-cell phrase, ten negative tokens,
a MIME conflict, an OLE container, a not-a-package, an oversized object, a 1-millisecond budget producing
`docx_parser_timeout`, **a successful parse immediately after a terminated one** (the proof that the thread was really
gone), a macro-enabled package, a hidden-only document, the absence of a partial document beside a failure, and
determinism across two runs.

**`attachment-text-extraction.spec.ts` (37).** The DOCX ceiling applied by declared type through the same function; a
real package extracted through the shared entry point and the shared normalizer; the vocabulary map asserted **totally**;
a legacy `.doc` reported as `encrypted_or_password_protected`; the definitive/transient split; and a `.docx` wearing
`text/plain` refused rather than indexed as a container.
---

## §9. Changed files

| File | Change |
|---|---|
| `apps/api/src/modules/correspondence/docx-extraction-contract.ts` | **new** — vocabulary, ceilings, MIME guard, result union; zero imports |
| `apps/api/src/modules/correspondence/docx-ooxml-package.ts` | **new** — the bounded ZIP/OPC reader; the ONE XML engine (`walkXml`) with the DTD/CDATA/BOM/entity policy |
| `apps/api/src/modules/correspondence/docx-wordprocessingml.ts` | **new** — the document walker and the extraction policy |
| `apps/api/src/modules/correspondence/docx-text-extraction.worker.ts` | **new** — the isolated thread |
| `apps/api/src/modules/correspondence/docx-text-extraction.ts` | **new** — entry point: cheap refusals, spawn, terminate, reply validation |
| `apps/api/src/modules/correspondence/docx-ooxml-package.spec.ts` | **new** — 35 tests |
| `apps/api/src/modules/correspondence/docx-wordprocessingml.spec.ts` | **new** — 36 tests |
| `apps/api/src/modules/correspondence/docx-text-extraction.spec.ts` | **new** — 27 tests |
| `apps/api/test/docx-fixtures.ts` | **new** — deterministic DOCX writer (CRC-32, local headers, central directory, EOCD) and the canonical fixture |
| `apps/api/src/modules/correspondence/attachment-text-extraction.ts` | the DOCX type joins the supported set; the per-format byte ceiling; the DOCX reasons and their total mapping; dispatch to the DOCX path |
| `apps/api/src/modules/correspondence/attachment-text-extraction.spec.ts` | the MIME set asserted with DOCX in it; six DOCX-seam tests added |
| `apps/api/src/modules/correspondence/letter-search-source.service.ts` | the DOCX reasons classified definitive/transient |
| `apps/api/test/correspondence-search-source.e2e-spec.ts` | two new E2E tests (both executed, both passing) |
| `apps/api/package.json`, `package-lock.json` | `saxes@5.0.1` declared as a **direct** dependency of `apps/api` (it was only a transitive one) |
| `docs/reports/PHASE-SEARCH-CORRESPONDENCE-4-ATTACHMENT-CONTENT.md` | the `.docx` rows of the matrix and of "intentionally unsupported" now say what is true; the `.xlsx` row keeps its reason |
| `docs/reports/PHASE-SEARCH-CORRESPONDENCE-6-DOCX-TEXT-EXTRACTION.md` | this report |

**No migration, no schema change, no new environment variable, no new route, no new index.** The `#c` passage family, its
identifiers, the projection lifecycle, the backfill CLI and the reconcile CLI are untouched — which is the point: DOCX
joins the pipeline that already existed rather than growing a second one. The backfill and reconcile CLIs became DOCX-aware
**without an edit**, because both derive their work from `SUPPORTED_ATTACHMENT_CONTENT_MIME_TYPES` and
`attachmentContentByteCeiling`, which are now DOCX-aware.

Two behaviours of the TEXT and PDF families are **byte-identical** after this phase, and the phase-4/5 specs prove it:
`attachmentContentByteCeiling` still returns 512 KiB for the text family and 2 MiB for a PDF, and both dispatch branches
are untouched apart from the new one inserted between them.

---

## §10. Explicit non-claims

- **No OCR, and no image text.** A `.docx` whose letter is a picture contributes nothing from that picture. There is no
  vision path in this phase at all.
- **No TEXT BOXES.** A text box inside `w:drawing`/`w:txbxContent` IS visible to a reader of the letter and is
  **deliberately excluded**: it is layout-bearing content whose position in the flow this phase does not model, and
  including it wrongly would put a floating label into the middle of a paragraph. It is a **declared limitation**, pinned
  by a negative test (`DOCX_SENTINELS.TEXT_BOX`), not an accident. The same applies to `mc:AlternateContent` fallbacks.
- **No headers or footers.** They are separate parts and are not on the reader's three-part allowlist. A letter's running
  header is a page artefact, not the letter.
- **No comments, footnotes, endnotes or embedded objects.** Their PARTS are never inflated, so their text cannot be
  reached at all — the strongest form of exclusion available.
- **No `.doc`.** A legacy binary Word file is an OLE compound file and is refused as
  `encrypted_or_password_protected`, because those are the same bytes and this phase cannot tell them apart. `.docm`,
  `.dotx` and every macro-enabled variant are refused as `docx_macro_enabled`.
- **No page numbers, and no notion of a page.** WordprocessingML is a flow format; page breaks are a rendering decision
  the producer may or may not have recorded. This phase reads document ORDER, which is what the format actually holds.
- **No `word/styles.xml`, no theme, no numbering definitions** — the reader's allowlist is three parts, and only three.
- **No semantic claim about the embedding.** The E2E's provider is the existing deterministic double, exactly as in
  phases 1–5. The acceptance is about extraction, projection and retrieval through the production path; it says nothing
  about the quality of a commercial Persian embedding model.
- **No claim about byte-preserving round trips.** The text is an indexed artefact, not a document converter.

---

## §11. Operator notes

- `npm run search:backfill:correspondence` now indexes `.docx` content. `--no-content` restores the pre-content behaviour
  exactly.
- `npm run search:reconcile:correspondence -- --content` re-reads eligible attachments (DOCX included) and compares what
  they *would* produce with what is indexed. It never prints content, a name, or a key.
- A `.docx` that produced no passage is a **state**, not an error: the counters report `docx_no_text`,
  `docx_macro_enabled`, `docx_package_invalid`, `docx_ole_container`, `docx_xml_invalid` and so on, and the file is still
  findable by its name.
- A `.docx` that hit the **transient** set (`docx_parser_timeout`, `docx_parser_resource_limit`,
  `docx_parser_internal_error`) keeps whatever projection it already had. Re-run the backfill when the machine is quiet.
- The worker is spawned **per attachment**, terminated on every path, and bounded by `PARSE_TIMEOUT_MS` and a 256 MB old
  generation. In a **test or development** run the worker entry is the TypeScript source and it registers `ts-node` for
  its own module graph; in a **deployed** `dist` build it loads compiled siblings with plain `require` and never touches
  `ts-node`.
- **Bumping `saxes`** requires re-running `docx-ooxml-package.spec.ts` and `docx-wordprocessingml.spec.ts`: the DTD,
  CDATA, UTF-16 and unbalanced-markup refusals are pinned, and a parser whose behaviour changed would fail them rather
  than silently widen what this repository parses.

---

## §12. Note on the previous phases' reports

`PHASE-SEARCH-CORRESPONDENCE-4-ATTACHMENT-CONTENT.md` stated, correctly for its phase, that `.docx` was not extracted and
that no DOCX parser was installed. **Two lines were edited** — the matrix row and the "intentionally unsupported" row —
because leaving them would have made the current repository's own documentation false about the current repository. The
rest of that report is untouched: it is a record of what was true when it was written, and every statement in it about
text, CSV and the reasoning behind refusing a parser on convenience grounds remains exactly right.

`PHASE-SEARCH-CORRESPONDENCE-5-PDF-TEXT-LAYER.md` is untouched. This phase reused its isolation shape (a worker with
declared `resourceLimits`, a wall-clock budget, `terminate()` before resolving) rather than inventing a second one, and its
report's account of the transient/definitive split is the account this phase extended by nine reasons.