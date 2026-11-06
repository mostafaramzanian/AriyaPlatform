# PHASE SEARCH-CORRESPONDENCE-11 — CORRESPONDENCE SEARCH COVERAGE EXPANSION: THE OFFICIAL LETTER DATE

**Status: COMPLETE** (unit-verified; no database was touched, and the reason is stated in §10).

| Item | Value |
| --- | --- |
| Worktree | `E:\Ariya-Dev\.tmp-p11-wt` — established detached at the verified release commit, now on `release/correspondence-search-11` (§12.4) |
| Baseline commit | `ed590e4` — `docs(correspondence): record the Phase 10C report commit hash` (tip of `release/correspondence-search-10a`) |
| Phase commit | **`c1a7405`** on `release/correspondence-search-11` — 8 files, +1303 / −22 |
| Search source | `correspondence.letter` (UNCHANGED key, route template, weight class, entitlement declaration, identifier formats) |
| New passage family | `${letterId}#d` — the OFFICIAL LETTER DATE (family 5 of 5) |
| Module | `apps/api/src/modules/correspondence` + `apps/api/scripts/reconcile-correspondence-letter-search.ts` |
| Schema / migration | **NONE.** `Letter.letterDate` is an existing, already-selected column — no DDL, no migration |
| Storage (MinIO) interactions | **NONE.** The family reads one column on a row the projection already reads |
| Estimated cost | one extra `SearchDocument` row and one extra embedding call per letter THAT STATES A DATE (§9) |

---

## 1. Executive summary

Ten phases built `correspondence.letter` and made its metadata, body, attachment names, extracted attachment text and
personal-archive folder names findable. This phase asks the same question the last coverage phase asked — **can a user
find a letter by a value the workspace puts in front of them?** — and closes the one remaining answer that was *no*.

**The official date of a letter was not searchable.** `Letter.letterDate` is the date the organization put ON the
letter: it is entered in the composer as a Jalali day, stored by `letterDateToInstant` as midnight Tehran of that day,
and rendered on the letter page, the printed letter and every list by `formatCorrDate`. A user who could see
`1405/04/10` on a letter could not find it by typing `1405/04/10`. It is now the module's FIFTH passage family,
`${letterId}#d`, inside the EXISTING source: no new search source, no new registry, no new permission, no second
authorization system, no schema change and no migration.

Four things make the implementation smaller than the family count suggests:

1. **The column was already read.** `LETTER_SEARCH_SELECT` has selected `letterDate` since the projection's first
   phase, as the first candidate of the card's display date (`letterSearchTimestamp`). Nothing new is exposed, no new
   `select` line and no new read path — the family is a pure derivation of a value the projection already holds.
2. **The text is the workspace's own spelling.** The projection indexes the canonical Jalali key the API contract
   already defines (`formatJalaliDateKey`, `1405/04/10`) plus the compact spelling a person actually types
   (`1405/1/1`). The card's Persian-digit rendering folds onto the same tokens because the platform's ONE normalizer
   maps both digit scripts to ASCII on the index AND the query path — so this phase adds no normalizer, no second
   spelling table and no locale.
3. **The identity is the letter, not the value.** A CORRECTED date keeps the same passage id, so a correction is an
   ordinary idempotent upsert. A CLEARED date is pruned by name and exactly, in the same pass that re-projects the
   letter. A trashed letter's date passage is withdrawn with every other fragment.
4. **It is not an identifier.** No Jalali-date format is added to `QUERY_IDENTIFIER_FORMATS`, deliberately: a recognised
   identifier hard-constrains its namespace to the identifier arm, and a DATE NAMES A DAY rather than a row. The date is
   indexed as ordinary text and matched by the ordinary lexical arm (§5.4).

The phase also fixed a class of *test* fragility rather than a defect: seven existing assertions identified a projection
record by its POSITION (`records[records.length - 1]`), which the new family invalidates by design. They now identify it
by IDENTITY — a strictly stronger claim — and two of them now assert the whole family ORDER instead of a count (§8.2).

**Scale of the change: 7 files (1 new module, 1 new spec, 4 edited, 1 new report), no schema, no dependency, no
configuration, and no behaviour change for any letter that states no date** — which is every letter the existing
end-to-end suite creates, and which is why that suite is unaffected (§10.4).

---

## 2. Exact baseline

```
worktree : E:\Ariya-Dev\.tmp-p11-wt
HEAD     : ed590e4   docs(correspondence): record the Phase 10C report commit hash   (detached HEAD)
status   : clean (git status --porcelain produced NO output before the first edit)
```

The MAIN working tree (`E:\Ariya-Dev` itself) was **already substantially dirty** before this phase began — a
long-standing pre-existing state (948 entries in `git status --porcelain`, hundreds of modified/deleted paths across
`apps/api`, `apps/web`, `docs`, `scripts`). That state is not this phase's and was neither touched, staged, reverted nor
repaired. It was snapshotted before the first edit and re-checked afterwards (§8.4).

**Module resolution in a secondary worktree, stated because it is the one environmental hazard this phase hit.** A git
worktree carries tracked files only, so `.tmp-p11-wt` had no `node_modules` and `apps/api/src/generated/*` (the
gitignored Prisma clients) did not exist. Both were resolved WITHOUT installing anything and WITHOUT touching a tracked
file:

| Need | Resolution | Why it is safe |
| --- | --- | --- |
| `node_modules` | one NTFS **junction** `.tmp-p11-wt\node_modules` → `E:\Ariya-Dev\node_modules` | `node_modules/` is gitignored, so the junction is invisible to `git status`; nothing was installed and the shared tree is only read |
| Prisma clients | `prisma generate` for all NINE owners run **inside the worktree** with dummy datasource URLs | output lands in `.tmp-p11-wt/apps/api/src/generated/`, which is gitignored; generating from the worktree's own schemas means the types describe the worktree's HEAD rather than the dirty main tree |

Both are recorded because a reader reproducing this phase will meet the same two walls, and because "it typechecked" is
not evidence if the typechecker could not resolve the generated client.

**Both worktrees are left in place on purpose** (`.tmp-p11-wt` for this phase, `.tmp-p11-base` for the baseline
comparison in §10.3) — the repository already keeps several such scratch worktrees. They were NOT deleted, and that is a
deliberate safety decision rather than an oversight: each contains a junction into the SHARED `E:\Ariya-Dev\node_modules`,
and a recursive delete that follows a junction destroys the target's contents. Leaving two gitignored scratch trees is
the cheap option; deleting the repository's dependency tree is not.

---

## 3. The gap, measured rather than asserted

The claim "the official date was not searchable" is not an impression. It was established from the projection's own
source, in three places:

| Evidence | What it shows |
| --- | --- |
| `LETTER_SEARCH_SELECT` selected `letterDate`, and its allowlist comment reads *"letterDate, sentAt, createdAt — the display date, in preference order"* | the column was read for the CARD's timestamp only; nothing projected it |
| `letterSearchMetadataFields` returns **seven** fields — number, subject, category, status label, urgency label, classification label, people | the metadata passage carried no date, and the list already sits at seven of the platform's `MAX_SEARCH_CONTENT_FIELDS` (**eight**) |
| `letterSearchProjections` returned four families: body, file name, content windows, archive entry | no family carried the date |

The composer is what makes this a *user-visible* gap rather than a data curiosity: `letterDateToInstant` exists because
the client sends a Jalali date KEY (`1405/04/10`), `parseJalaliDateKey` accepts exactly that wire format, and the
workspace renders the same day back on every surface. The value a user reads is a value a user will type.

### 3.1 Candidates that were MEASURED and REJECTED

Every other not-yet-indexed area of the module was re-examined before this one was chosen. The rejections are recorded
so a later reader does not re-open them by accident:

| Candidate | Decision | Reason (measured) |
| --- | --- | --- |
| `LetterTrackingEvent` (`type`, `actorId`, `recipientUserId`, `metadata`, `createdAt`) | REJECTED | no searchable identifier exists; indexing event TYPES would disclose provenance that `getTracking` masks from non-senders (the phase-7 decision, re-verified) |
| Referral instruction / level (`LetterReferral`) | REJECTED | genuinely private, and a shared passage would disclose it to every viewer of the letter (the phase-7 deferral, unchanged) |
| BCC recipient identities | REJECTED | `getLetterFor` masks BCC identities from every viewer except the sender; indexing one would tell a TO recipient who else was addressed |
| `Letter.classification` raw enum | ALREADY COVERED | indexed as its DISPLAY term; the raw member is deliberately never indexed |
| `LetterSignature` file name | REJECTED | its only authorized reader is its owner, and a rendered signature is an image, not text (the phase-7 deferral) |
| Incoming/outgoing registration numbers (in/out registry) | NOT APPLICABLE | the schema has no such model — `letterNumber` (`AR-{year}-{seq}`) is the only official number and it is already an identifier format |
| `scheduledAt` / `sentAt` / `createdAt` | REJECTED | these are EVENTS, not the letter's own date; a passage per event would make one day's send batch a family, and the card's display timestamp already falls back through them |

`letterDate` was therefore the one remaining value that is **on the screen, authored by a human, and absent from the
index**.

---

## 4. What "the official date" means here, precisely

| Fact | Value |
| --- | --- |
| Column | `Letter.letterDate` — `DateTime?`, nullable |
| Written by | `letterDateToInstant(JalaliDateKey)` = midnight at the START of that Jalali day in `Asia/Tehran` |
| Wire format | `YYYY/MM/DD`, Latin digits, zero-padded (`formatJalaliDateKey` / `parseJalaliDateKey`, `src/calendar/jalali.util.ts`) |
| Rendered as | `Intl.DateTimeFormat('fa-IR-u-ca-persian', …)` → the same day in PERSIAN digits (`formatCorrDate`) |
| Absent when | the letter is a DRAFT nobody dated (the column is nullable; the composer sends `null` until a human fills it in) |
| Displayed by | `letterSearchTimestamp` = `letterDate ?? sentAt ?? createdAt` (UNCHANGED by this phase) |

The two spellings above differ ONLY in digit script, and the platform's single normalizer folds both Arabic-Indic and
Extended Arabic-Indic digits to ASCII on the index and the query path. That is the whole reason a Persian-digit
rendering and a Latin-digit wire value can be one searchable token sequence — and it is why this phase needed no third
representation of a date.

### 4.1 The time zone is a correctness requirement, not a detail

`00:00 Asia/Tehran` is `20:30 UTC` of the PREVIOUS Gregorian day. Recovering the day must therefore read the instant in
`Asia/Tehran` (`instantToJalaliDate(instant, APP_TIME_ZONE)`); a UTC read would project a date ONE DAY EARLY for every
letter — a defect that presents as wrong data rather than as a bug. `letter-date-text.spec.ts` pins the boundary with
two instants **ninety minutes apart that are one Jalali day apart**, and asserts that the stored instant for
`1405/04/10` is exactly `2026-06-30T20:30:00.000Z`.

### 4.2 The Jalali boundary is the calendar module's, not a copy

`instantToJalaliDate` and `formatJalaliDateKey` are imported from `src/calendar/jalali.util.ts` — the ONE Jalali
implementation in the Core backend — exactly as `letter-number.service.ts` already imports them for the number's Jalali
year. A second conversion inside the correspondence module would be precisely the drift that module exists to prevent,
---

## 5. The design, decision by decision

### 5.1 A new passage family, `${letterId}#d`

The module's passages are a small, deliberately disjoint id space. This phase adds the fifth member:

| Family | Selector | Cardinality | Added by |
| --- | --- | --- | --- |
| BODY / metadata | `#0` … `#119` (digits) | positional, from the body text | phases 2 + 7 |
| ATTACHMENT name | `#a<attachmentId>` | one per attachment | phase 3 |
| ATTACHMENT content | `#c<attachmentId>_<index>` | windows per attachment | phase 4 |
| PERSONAL ARCHIVE | `#f<archiveEntryId>` | one per filed entry, per user | phase 7 |
| **OFFICIAL DATE** | **`#d`** | **exactly one per letter that states a date** | **this phase** |

The selector is the BARE MARKER `d`, with nothing after it, and that is the only genuinely new shape in the id space:
every other family names *which* attachment, *which* window, *which* entry. A letter states ONE date, so there is
nothing to identify beyond the letter, and `parseLetterDatePassageId` refuses every selector that carries anything else
(`#d0`, `#dx`, `#date`, `#D`) rather than trying to interpret it.

**Disjointness is by ALPHABET, in both directions**, which is the property the module's parsers rest on: digits, `a`,
`c`, `f`, and the bare `d`. No parser can accept another family's id, so a misparse — which every caller must treat as
"refuse" — cannot happen by accident. `letter-search-passages.spec.ts` asserts this in both directions for the new
family, and the platform's `MAX_SEARCH_ENTITY_ID_LENGTH` (128) is asserted to hold.

### 5.2 The id does NOT contain the date, and that is a correctness requirement

A date passage id would have been *expressible* as `#d1405/04/10`. It is deliberately not. Identity that embeds the
value makes a CORRECTION mint a new id and orphan the old one: the superseded date's passage would become unnameable
(the value it was minted from no longer exists on the row), so it could never be pruned and would stay searchable
forever. With the stable id, a correction is an ordinary idempotent upsert of one row — which is exactly what
`letter-search-source.service.spec.ts` asserts by comparing the id list before and after a change of date.

### 5.3 A separate passage, NOT an eighth metadata field

The metadata passage is the natural alternative home and it was rejected on arithmetic, not taste. It carries seven of
the platform's `MAX_SEARCH_CONTENT_FIELDS` (**eight**). Putting the date there would put EVERY letter at the ceiling, so
the next field anybody wanted would refuse the whole projection for every letter in every tenant — a silent,
data-independent, whole-corpus failure. A separate passage also:

* keeps the date's tokens out of the body's `ts_rank_cd` neighbourhood, so a date query cannot outrank the letter's own
  text;
* gives the family its own identity to prune, which is what makes "the date was cleared" expressible;
* leaves `letterSearchMetadataFields` — and every assertion written against it — untouched.

### 5.4 Ordinary text, NOT a new identifier format

`src/search/identifier-domains.ts` states that a recognised identifier is a HARD CONSTRAINT on the namespace that
carries it: for every candidate in an owned namespace, the identifier arm becomes the ONLY retrieval path. That rule is
right for a code, because a code names ONE row that must be able to satisfy it. A DATE NAMES A DAY: dozens of letters
carry it, none of them "is" it, and a `phraseto_tsquery` adjacency claim about it would silence the semantic arm for
every date-shaped query while asserting an identity that does not exist.

So `QUERY_IDENTIFIER_FORMATS` is untouched, the date is indexed as ORDINARY TEXT, and the ordinary lexical arm
(`plainto_tsquery`, which ANDs the query's tokens) does the work. The side effect is worth stating plainly: a
date-shaped query is still recognised by the extractor as an `hr-code` **shape** (a separator-bearing
alphanumeric token), so it constrains the HR namespaces exactly as any other `ddd/dd/dd` string always has — and
correspondence is NOT in those namespaces, so nothing about this source's reachability changes. That behaviour is
---

## 6. The lifecycle: mint, upsert, prune, withdraw, authorize

Every one of the five lifecycle points the module owns was extended, and each extension is one line plus its reason.
The rule they all follow is the module's existing one: **the index is a derivation of the letter, and nothing is ever
inferred from the index**.

### 6.1 Mint — `letterSearchProjections` (the mapper)

The fifth family is APPENDED LAST:

```
[...bodyRecords, ...attachmentRecords, ...contentRecords, ...archiveRecords, ...dateRecords]
```

Appended, not inserted, for the same reason phases 3, 4 and 7 appended theirs: the four earlier families' order is
compared by tests and by the operator's reconciliation script, and a family that renumbered an existing record would
make two projections of one letter disagree for no reason. The record carries `entityId`, the PARENT's `tenantId`
(a date has no tenancy of its own), `searchContent: [dateText]` — the date and NOTHING else, since repeating the
metadata into it would make a date query retrieve the letter through the family that answers a different question — and
`sourceUpdatedAt: row.updatedAt`.

A letter that states NO date contributes NO record. That is a REFUSAL rather than an empty row, because
`SearchDocument.searchText` carries a non-blank CHECK and a per-row silent refusal reported as a written batch is the
failure this avoids. The mapper's own docstring now states the same rule for the date family that it always stated for
an attachment whose name sanitizes to nothing.

### 6.2 Upsert — a corrected date is the SAME id (§5.2)

### 6.3 Prune — a CLEARED date is withdrawn by name, exactly

`projectRows` prunes after a successful projection, and the date family joins the tail-prune list with an EXACT id:

```
...(letterDateSearchText(row.letterDate) === null ? [letterDatePassageId(row.id)] : [])
```

Exact, unlike the body's positional tail and the archive family's per-entry ids, because the deciding fact is a column
on the very row this pass just read. Omitting it would leave a superseded date searchable after the letter stopped
stating one — the exact divergence the reconciliation script exists to report.

### 6.4 Withdraw — `discard` names the id UNCONDITIONALLY

`discard(letterIds)` holds ids, not rows, so it cannot ask whether a given letter states a date. It therefore names the
family's whole possible range — which is ONE fixed id — and lets the platform's idempotent delete be inert:

```
...letterDatePassageIds(letterId)
```

This is the same "name the whole range and let the delete prune" rule the body family follows with 120 candidates and
the content family with 40 per attachment; the only difference is that this family's worst case is a single no-op.
Leaving it out would leave the last thing a user read about a trashed letter in the shared index.

`withdrawAttachmentPassages` needs NO change: a detachment cannot affect a fact about the letter. The spec asserts that
the DETACH path names the date id NOWHERE.

### 6.5 Authorize — the one new branch, and it fails closed

A passage the platform found in the index must be answered or refused, and the generic fallback answers with the
BODY's first window — which for a date passage would be a snippet from an unrelated paragraph. The date branch
therefore comes BEFORE the fallback and re-derives the fact from the LIVE row:

```
if (passage.kind === 'DATE') {
  const officialDate = letterDateSearchText(row.letterDate);
  if (officialDate === null) continue;      // the projection could not have produced this passage
  entries.push({ entityId, aggregateEntityId: row.id, title: …, snippetFields: [officialDate], … });
  continue;
}
```

Three properties, each asserted:

* the card is the LETTER (`aggregateEntityId: row.id`), so a date match opens the letter rather than a fragment, and ten
  passages of one letter collapse to one result — the same aggregation every other family uses;
* the snippet is the value the caller matched, in the same two spellings the projection indexes;
* a passage whose letter no longer states a date is DROPPED rather than repaired — the fail-closed shape the attachment
  and archive branches already use. The id `#d` carries no date of its own (§5.2), so the live row is the only source
  of truth, and there is nothing else to consult.

NO second read is added: the date is a column on the row the batch already fetched and already proved visible to the
actor. No object store, no index read, no new query — this is the cheapest family in the adapter, deliberately.

---

## 7. Operator tooling: the reconciliation script knows the family

`scripts/reconcile-correspondence-letter-search.ts` re-derives what every letter SHOULD have and compares it with what
is in `SearchDocument`, because an adapter with no handle on the index cannot check itself. A family the script does not
know about is a family whose stale rows it will never report, so leaving it out would have left a silent hole: a letter
whose date was CLEARED would keep its superseded passage forever, with the diagnostic reporting "reconciled".

Four small changes, each mirroring an existing family:

| Change | Detail |
| --- | --- |
| `LETTER_FIELDS` | `+ letterDate: true` — read for exactly one question ("does this letter state an official date?") and never printed, exactly as `bodyHtml` is read for passage arithmetic and never printed |
| `expectedDatePassageIds(letter)` | `letterDateSearchText(letter.letterDate) === null ? [] : [letterDatePassageId(letter.id)]` — the SAME helper the mapper uses, so the diagnostic and the projection cannot disagree about whether a passage should exist |
| the expected-id union | the family joins `[...bodyIds, ...attachmentIds, ...archiveIds, ...dateIds]`, so it is counted in `passages expected` and compared against the index |
| a new finding label | `missing date passage` — its own label for the same reason the archive family has one: a missing date passage is repaired by re-projecting THAT letter, and an operator should not have to infer it from a generic count |

The STALE side needs no new code: a date id for a letter that no longer states a date is in no expected set, so it is
reported by the existing `stale or orphan passage` finding — and it is also withdrawn by the prune in §6.3, so the two
mechanisms agree by construction rather than by coincidence. A letter with NO date contributes no expected id, so the
new finding can never fire for a draft.

The script's own exit-code contract is untouched: `0` reconciled, `2` divergence, `1` the check could not run.

---

## 8. Tests: what was added, what was strengthened, and what the proof covers

### 8.1 A new spec for the new pure module — `letter-date-text.spec.ts` (6 tests)

* the ROUND TRIP through `letterDateToInstant` — the function that actually stores the column — for two different days;
* the TEHRAN day boundary: the stored instant for `1405/04/10` is asserted to be exactly
  `2026-06-30T20:30:00.000Z`, and two instants ninety minutes apart are asserted to be one Jalali day apart;
* the DISTINCT spellings (`1405/01/01 1405/1/1`) and the deduplication when they coincide (`1405/12/29`);
* `null` for a null date, for an `Invalid Date` and for a non-`Date` value;
* purity/determinism (the property that makes re-projection an upsert);
* the TOKENS the lexical arm depends on — a Persian-digit query built from `\u06F…` escapes, the three spellings that
  MUST match, and `1405/05/10` asserted NOT to match.

### 8.2 New identity tests, and seven existing tests made stronger

`letter-search-passages.spec.ts` (**+5 tests**): the minted id and the range of one; the dispatcher's new `DATE` kind;
disjointness in BOTH directions against all four other families; the refusal of every malformed selector (`#d0`, `#dx`,
`#date`, `#D`, `#d#d`, a spaced owner, an empty owner, an over-long owner); and the platform's entity-id bound.

`letter-search-source.service.spec.ts` (**+6 tests**) — the mapper and the adapter end to end: the single APPENDED
record with its tenant, its version, its validator result and the explicit absence of the letter's own number and
subject from it; the absence of any record for an undated letter with the rest of the projection untouched; the SAME id
across a correction; the EXACT prune when the date is cleared; the id named for EVERY trashed letter; and the
authorization answer (card, title, date snippet, platform validator) plus its refusal once the date is gone or the
letter is unreadable.

Seven EXISTING assertions in that file identified a record by POSITION, which the new family invalidates by design.
Each now identifies it by IDENTITY — a strictly stronger claim:

| Assertion | Before | After |
| --- | --- | --- |
| the attachment-passage test | `records[records.length - 1]` is the attachment; `toHaveLength(bodyCount + 1)` | the record is found by its id AND the whole family ORDER is asserted as an array |
| the blank-name test | `toHaveLength(letterBodyProjectionCount(row))` | the exact id list: the body range plus the one date record |
| the leak test | `records[records.length - 1]` | found by id |
| the "unchanged by attachments" test | the whole projection is a prefix | the BODY range is a prefix — which is what the claim always meant |
| two tenant/version tests | the last record carries the row's tenant/version | EVERY record does |
| the batch-bound test | `toHaveBeenCalledTimes(2)` | the CLAMP is asserted on every call, and the move from 2 to 3 calls is stated as the consequence of 205 letters now yielding 410 records |

Two of those upgrades are worth their own sentence: the batch-bound test now asserts the property it was always about
(the platform's per-call limit) instead of a number that merely followed from it, and the ordering test now pins WHERE
each family sits rather than how many there are. The date family's arrival made both more honest.

### 8.3 What is asserted at which level, and where the proof stops

| Level | What it proves |
| --- | --- |
| `letter-date-text.spec.ts` | the TEXT and its tokens: the Jalali day, the Tehran boundary, both spellings, and the AND-semantics a `plainto_tsquery` performs |
| `letter-search-passages.spec.ts` | the IDENTITY: the id space stays disjoint and every malformed shape is refused |
| `letter-search-source.service.spec.ts` | the MAPPING and the LIFECYCLE: one appended record; no record without a date; upsert on correction; exact prune; withdrawal on trash; and the authorization answer and refusal — every shape crossing the port run through the platform's OWN `validate*` functions |
| `scripts/reconcile-correspondence-letter-search.ts` | the DIAGNOSTIC: it re-derives the family through the same helper, reports a missing one under its own label, and reports a stale one through the existing finding (checked statically; see §10.5) |

### 8.4 Why the descriptor, the predicate and the privacy surface are untouched

The phase changed NO descriptor field (`key`, `routeTemplate`, `weightClass`, `identifierFormats`, entitlement
declaration), NO column allowlist member, NO lifecycle hook and NO predicate: `LETTER_SEARCH_SELECT` already carried
`letterDate`, and `activeVisibleLetterWhere` / `scopeFor` / the visibility module were not edited at all. The existing
privacy-positive assertions — the leaky fixtures that must never reach the index — run unchanged and still pass, and
the new record is asserted to contain the DATE ALONE, with the letter's number and subject explicitly asserted ABSENT
from it.

---

## 9. Cost, stated rather than hidden

| Resource | Effect |
| --- | --- |
| `SearchDocument` rows | **+1 per letter that states a date.** A draft with no date adds nothing |
| Embedding calls | **+1 per letter that states a date.** This is the family's only real cost and it follows from the module's existing design: one row holds one vector, so every additional passage is one additional provider call. A dated letter therefore costs one more embedding than it did, and an undated one costs exactly what it did |
| Lexical index size | one short field (~20 characters: `1405/04/10 1405/4/10`, or ~10 when the spellings coincide). Trivial beside a 2 000-character body window |
| Query path | **zero new work.** No new arm, no new identifier, no new read: the ordinary lexical arm matches the passage exactly as it matches any other text |
| Authorization path | **zero new reads.** The date is a column on the row the batch already fetched; the branch decides from it and issues no query |
| Migration / DDL | none |
| New dependencies | none |
| New configuration | none |

The honest cost is therefore: **one extra row and one extra embedding per dated letter**, in exchange for a value that
is printed on the letter being findable. A tenant with 100 000 dated letters pays 100 000 more rows — the same order as
one attachment's 40 content windows on 2 500 letters, which is a cost this feature already accepts for attachment text.

---

## 10. Verification: what was run, and what it showed

All numbers below come from commands run in this phase's worktree. The runner is the repository's own (`node
--experimental-vm-modules <root>/node_modules/jest/bin/jest.js`, i.e. exactly what `apps/api`'s `test` script
executes), against the worktree's OWN generated Prisma clients.

### 10.1 The change surface (unit) — 32 suites, 975 tests, ALL PASS

```
src/modules/correspondence   (letter-search-source • letter-search-passages • letter-date-text •
                              letter-body-text • letter-attachment-name • attachment-text-extraction •
                              pdf/docx/xlsx extraction • the service, trash-wiring, isolation, registration)
src/platform/search-source   (contract • service • embedding)
src/search                   (service, composition, ranking, snippet, persian-normalize,
                              query-identifiers, identifier-domains)
src/runtime-policy.spec.ts   •  src/architecture-boundaries.spec.ts

Test Suites: 32 passed, 32 total
Tests:       975 passed, 975 total
```

The two boundaries that matter most for a change of this shape are in that list and green: `runtime-policy.spec.ts`
(the emit-time policy contract) and `architecture-boundaries.spec.ts` (the module import boundary — which the new spec
honours by importing only `src/search/persian-normalize` and `src/calendar/jalali.util`, modules the correspondence
module already imports).

### 10.2 The whole unit suite — 379 suites, 6 228 tests

```
Test Suites: 3 failed, 1 skipped, 375 passed, 378 of 379 total
Tests:       1 failed, 13 skipped, 6214 passed, 6228 total
```

### 10.3 The three failures are PRE-EXISTING, and that was MEASURED, not argued

A second, pristine worktree was created at this phase's baseline commit (`ed590e4`) — `node_modules` junctioned and all
nine Prisma clients generated the same way — and the three failing suites were run there with NONE of this phase's
changes present:

| BASELINE (`ed590e4`, no changes) | WITH PHASE 11 (full run) |
| --- | --- |
| `FAIL commerce/search/commerce-search-source.service.spec.ts` | same |
| `FAIL commerce/quotation/quotation.service.spec.ts` | same |
| `FAIL hr/employees/employees.service.spec.ts` | same |
| `Test Suites: 3 failed, 3 total` | `3 failed` |
| `Tests: 1 failed, 20 passed, 21 total` | `1 failed` (the same test) |

Identical failure set and identical single failing test. Their causes are independent of this phase, and each is named
from the runner's own diagnostic:

| Suite | Cause |
| --- | --- |
| `commerce/quotation/quotation.service.spec.ts` | `TS2345` — its storage double lacks `readObject`, which `IStorageProvider` has required since the attachment-content work. Neither file is touched by this phase |
| `commerce/search/commerce-search-source.service.spec.ts` | `TS2741` — its actor literal lacks `permissions`, required by `SearchSourceActorContext`. Same reasoning |
| `hr/employees/employees.service.spec.ts:398` | the documented date-dependent expectation (`monthlyHires[5]`), which shifts with the wall clock |

Why `tsc` did not catch the two compile errors: the project's `tsconfig.json` EXCLUDES `**/*spec.ts`, so a spec is
typechecked only when jest actually runs it. That is a pre-existing property of this repository and it is exactly why
the baseline-worktree comparison — rather than an argument from the diff — is the evidence offered here.

### 10.4 The end-to-end suite: NOT RUN, and NOT EDITED — with the reason and the evidence

`test/correspondence-search-source.e2e-spec.ts` was neither executed nor modified. Both halves are deliberate:

* **It cannot run in this environment as-is**, and running it is an environment-mutating operation: the harness needs
  `apps/api/.env.e2e` (absent from the worktree), a dedicated PostgreSQL cluster pinned by `system_identifier`
  (`aria-e2e-postgres`, reached on :5545 — a container that does not exist here), and it then runs ALL migrations plus
  `db:seed` and creates and tears down real tenants inside a shared docker cluster. Standing up a shared, seeded
  cluster to validate a metadata-only change is neither proportionate nor safe here.
* **It is unaffected, and that is checkable.** The file contains ZERO occurrences of `letterDate`: every letter it
  creates through the API omits the field, so `letterDateToInstant(undefined)` stores `null` and THIS PHASE MINTS NO
  DATE PASSAGE FOR ANY OF THEM. Every count assertion in that file (`projectionCount(...).toBe(0)`, `.toBe(1)`,
  `before - 1 - goneContent.length`, the exact `sourceId` lists) therefore holds unchanged — which is precisely why the
  phase's own unit expectations moved while that suite's would not.

**What this phase consequently does NOT prove, stated plainly:** that a dated letter's passage reaches `SearchDocument`
in a real database, and that real PostgreSQL retrieval answers the query `1405/04/10` with it. The token-level proof of
the second half is in `letter-date-text.spec.ts` (the query's tokens are a subset of the passage's, under the ONE
normalizer both paths run), but the `tsvector`/`tsquery` behaviour of a slash-separated numeric triple is asserted at
the token level rather than against PostgreSQL. A database-backed assertion is the natural follow-up (§11.2).

### 10.5 Static checks

| Check | Command | Result |
| --- | --- | --- |
| Project typecheck (`src/**`; specs are excluded by the repo's own config) | `tsc --noEmit -p tsconfig.json` in the worktree | **exit 0**, no output |
| The reconciliation script — NOT covered by the project tsconfig, which includes only `src/**` | `tsc --noEmit --strict --esModuleInterop --skipLibCheck --experimentalDecorators --emitDecoratorMetadata --target ES2021 --module commonjs --moduleResolution node --resolveJsonModule scripts/reconcile-correspondence-letter-search.ts` | **exit 0**, no output |
| Whitespace, conflict markers | `git diff --check` (§12.2) | clean |
| The main working tree | `git status --porcelain` snapshot compared before and after (§12.3) | unchanged |

The second row is worth its own sentence: the operator script is executed with `ts-node`, so a type error in it would
surface only when an operator ran it during an incident. Typechecking it explicitly is part of this phase rather than
an assumption about the project config.

---

## 11. Residual risk and the honest limitations

### 11.1 Recall is deliberately wider than before

A query that happens to be a number matching a date token (`12`, `1405`, `04`) can now retrieve letters through their
date passage. This is the intended shape of the change — the family exists to be found — but it is a REAL recall
change for short numeric queries, and it is the one behaviour difference an operator should expect. It cannot disclose
anything: the passage is authorized by the parent letter exactly like every other family, and a date is already printed
on the letter page of any letter a viewer may read.

### 11.2 The database-backed assertion is the follow-up, not a claim

See §10.4. The natural next increment is one E2E case inside the EXISTING file (create a letter with
`letterDate: '1405/04/10'`, send it, assert the projection gained `${id}#d`, then assert the search surface answers
`1405/04/10`) — which requires the dedicated cluster and therefore a deliberate, environment-mutating run rather than a
side effect of this change.

### 11.3 The family's cost is per dated letter (§9)

### 11.4 A Gregorian spelling of the same day is NOT indexed

`2026-06-30` is not a spelling of this value that anybody can read off the workspace, so it is not indexed. If a
product decision ever wants Gregorian date search, it is an addition to `letterDateSearchText` (one more spelling in the
same field, or a second family), not a redesign — and it must be a decision, because it doubles the token vocabulary of
every date passage.

### 11.5 The month name is NOT indexed

A Persian month name would make one common word retrieve every letter of one month of one year — a recall change nobody
asked for, and one indistinguishable from a body match. Stated so the boundary is a decision rather than an omission.

---

## 12. Changed files, and the state of both working trees

### 12.1 Files (7: 2 new modules/specs, 3 spec/service edits, 1 script, 1 report)

| File | Nature |
| --- | --- |
| `apps/api/src/modules/correspondence/letter-date-text.ts` | **NEW** — `letterDateSearchText`: the official date as searchable text (canonical key + compact spelling, Tehran day, `null` for no date) |
| `apps/api/src/modules/correspondence/letter-search-passages.ts` | the `#d` family: mint / parse / range-of-one, the `DATE` kind in the union and in the ONE dispatcher, and the module header's family list |
| `apps/api/src/modules/correspondence/letter-search-source.service.ts` | the mapper's fifth family (appended last); the exact prune when a date is cleared; `discard` naming the id; the `authorize` branch; the `letterDate` column comment; imports |
| `apps/api/scripts/reconcile-correspondence-letter-search.ts` | `LETTER_FIELDS + letterDate`, `expectedDatePassageIds`, the expected-id union, and the `missing date passage` finding |
| `apps/api/src/modules/correspondence/letter-search-passages.spec.ts` | +5 identity tests for the new family and its disjointness |
| `apps/api/src/modules/correspondence/letter-search-source.service.spec.ts` | +6 lifecycle/authorization tests; 7 position-based assertions upgraded to identity-based |
| `apps/api/src/modules/correspondence/letter-date-text.spec.ts` | **NEW** — 6 tests for the text, the zone boundary and the tokens |
| `docs/reports/PHASE-SEARCH-CORRESPONDENCE-11-SEARCH-COVERAGE-EXPANSION.md` | **NEW** — this report |

Nothing else was modified: no schema, no migration, no descriptor, no controller, no DTO, no web file, no
configuration, no dependency, and no other module.

### 12.2 Worktree hygiene (measured)

```
git status --porcelain     → exactly the 7 files above (5 M, 3 ??)
git diff --check           → exit 0, no output (no trailing whitespace, no conflict markers)
git diff --stat            → 5 files changed, 469 insertions(+), 22 deletions(-)   [+ the 3 untracked files]
```

### 12.3 The MAIN working tree was NOT touched

Its pre-existing dirty state was snapshotted before the first edit and compared after the last:

```
BEFORE: 948 entries in git status --porcelain, hash -2123991658
AFTER : 948 entries in git status --porcelain, hash -2123991658    → IDENTICAL
```

(For the record, that tree's HEAD is `bb47450`, i.e. it is not even on this phase's baseline lineage; nothing in this
phase read it for content. The junction and the generated clients live in gitignored paths, so they appear in neither
tree's status.)

### 12.4 Commit

```
ref       : release/correspondence-search-11   (created AT this phase's baseline ed590e4, advanced by this commit)
commit    : c1a7405
message   : feat(correspondence): make the official letter date searchable (PHASE SEARCH-CORRESPONDENCE-11)
files     : 8 changed, 1303 insertions(+), 22 deletions(-)
```

`release/correspondence-search-10a` — the pending-release artifact awaiting production authorization (PHASE
SEARCH-CORRESPONDENCE-10C) — was NOT moved and NOT touched: its tip is still `ed590e4`. This phase's commit was made on
a NEW branch off that commit, so the deferred release artifact is exactly as it was found, and this phase's work is
durable and reviewable without asserting anything about that pending decision.

---

## 13. Operational rollout

**A migration is NOT needed** — no column, no index, no constraint was added. One operational step IS needed, and
skipping it would ship a feature that works only for mail written after the deploy.

1. **Understand why a backfill is required.** The lifecycle hooks project letters as they change; the letters ALREADY in
   `correspondence_db` carry a projection built without the date family. Until they are re-projected, a dated letter
   from before the deploy is still unsearchable by its date.
2. **Verify the target database.** Resolve `pg_control_system().system_identifier` for the `*_DATABASE_URL`s you are
   about to touch and confirm it is the intended environment. Do not run because a host name looked right.
3. **Dry run (counts only, no writes, no file reads):**
   `npm run search:backfill:correspondence -- --tenant=<uuid> --dry-run --no-content`
4. **Backfill the corpus WITHOUT reading any file:** drop `--dry-run`, keep `--no-content`. The flag governs the CONTENT
   family only; the date family is produced by the same mapper for every letter in the run, so this pass adds every
   missing date passage and touches no object. Run it in bounded batches
   (`--batch=50 --max=200`) and repeat; each run is idempotent, because identity is the passage id.
   Cost for the provider: ONE embedding per DATED letter in the run (§9).
5. **Reconcile:** `npm run search:reconcile:correspondence -- --tenant=<uuid>`. Before the backfill, dated letters
   report the NEW label `missing date passage` — which is the feature working as designed — and after it that label is
   absent. Any remaining finding is the pre-existing set (`stale or projection` labels), and every divergence should be
   investigated before it is repaired.
6. **Verify the capability where a user would:** search the Jalali day of a known dated letter, in Persian digits as the
   card prints it AND in Latin digits as the contract stores it, and confirm one card for the letter. Then search a
   DIFFERENT day in the same month and confirm it does NOT return it.
7. **Nothing to do in the web app:** the new family is invisible to the UI. The card is the letter (`aggregateEntityId`),
   so a date match opens the letter page exactly as a body match does, and no route, label or component changed.

No rollout flag, no feature toggle and no partial mode exists for this family, and none is needed: it is additive,
authorized by the same predicate as every other passage, and reversible by re-projecting (the passage is pruned when
the letter states no date).

---

## 14. Final status

| Area | Status |
| --- | --- |
| Official letter date (`Letter.letterDate`) | **implemented this phase** — searchable as family `#d`, in the canonical Jalali key and the compact spelling, in Tehran's day, for every letter that states one |
| Letter metadata (number, subject, category, status, urgency, classification, people) | covered — unchanged, re-verified (the metadata field list was deliberately NOT extended: it is at seven of the platform's eight) |
| Body, attachment names, attachment content, personal archive | covered — unchanged, re-verified, and their record ORDER is now pinned by a test |
| Corrected date | the SAME passage id (idempotent upsert), asserted |
| Cleared date | pruned by name, exactly, in the same pass, asserted |
| Trashed letter | the date passage is named for every letter, asserted |
| Authorization | answered with the letter card and the matched date; refused when the date is gone or the letter is unreadable, asserted |
| Answered by the platform's own validators | yes — every projection record and the authorization answer are run through `validate*` in the specs |
| Reconciliation | the family is re-derived through the same helper, reported under its own label, and its stale rows fall out of the existing finding |
| Descriptor / route / weight class / identifier formats / permissions | UNCHANGED |
| Schema, migration, storage, dependencies, configuration | UNCHANGED |
| Change surface | 7 files, +469/−22 in the five edited ones, no other module touched |

**COMPLETE.** The last unsearchable value the workspace puts in front of a user on a Correspondence record is now
indexed, inside the existing search source, behind the existing authorization predicate, with no schema change and no
new dependency — and the one thing this phase does NOT prove (real PostgreSQL retrieval of a dated letter) is named in
§10.4 and §11.2 rather than implied by a green unit suite.
