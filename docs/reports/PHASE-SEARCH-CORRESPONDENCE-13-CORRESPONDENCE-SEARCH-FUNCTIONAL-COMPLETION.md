# PHASE SEARCH-CORRESPONDENCE-13 — CORRESPONDENCE SEARCH, FUNCTIONAL COMPLETION

**Scope executed:** §2 (query semantics), §3 (real relevance ranking), §5 (BCC confidentiality),
§6 (front-end/API contract). **§4 (archive/tracking) DEFERRED by operator decision** — read-only
assessment recorded here, no code, no endpoints, no filters, no test surface added for it.

---

## A. Final status

| Item | Result |
| --- | --- |
| §2.1 multi-word query | **FIXED** — every word is now ANDed; Phase 12 matched only the first |
| §2.3 official-date filter | **FIXED** — bounds the letter's `letterDate` on whole Tehran days; Phase 12 bounded `createdAt` against UTC midnights |
| §3 `order=relevant` | **FIXED** — genuine, deterministic relevance ranking; Phase 12 returned newest-first and *said so in the DTO comment* |
| §5 BCC confidentiality | **FIXED** — the result page's recipients are filtered by the same rule `getLetterFor` uses; Phase 12 projected **every** recipient edge, BCC included |
| §6.1 preset restores party | **FIXED** |
| §6.2 true total | **FIXED** — `total` returned and displayed |
| §6.4 highlighting | **FIXED** — every occurrence of every word |
| §6.6 `scope` parameter | **FIXED** — `all` requires `correspondence.manage`; it was accepted and ignored |
| §6 export | **FIXED** — the date column now uses the OFFICIAL date the search filters on |
| §4 archive/tracking | **DEFERRED** (operator: Option D). Assessment in §I |
| API typecheck | **clean** |
| API ESLint (touched files) | **clean** |
| API jest (correspondence module) | **20 suites / 551 tests — 550 pass, 1 pre-existing worker-timeout flake** (see §J.3) |
| Web typecheck | **clean** |
| Web ESLint (touched files) | **clean** |
| Web jest (correspondence UI) | **6 suites / 62 tests — all pass** |
| Main worktree fingerprint | **UNCHANGED** — `ui-redesign @ bb47450`, dirty=958, staged=0, porcelain SHA256 `38F0FF81…` |

**NOT done in this phase, and not claimed:** the real-PostgreSQL/pgvector E2E acceptance run over a
disposable cluster, the tenant-scoped backfill, and the reconciliation probe. §K states exactly what
remains. Nothing in this report is inferred from the audit snapshot; every claim below was verified
against the source at `97e653b`.

---

## B. Provenance and the protected worktree

### B.1 Base

- Branch `phase/search-13-correspondence-functional`, created from **`97e653b`** — the Phase 12
  commit, verified to be a direct child of `0d20bcd` (the docs commit that records Phase 12's hash).
- The Phase 12 tree was taken from `.tmp-p11-wt` @ `97e653b`, `git status --porcelain` **empty**.

### B.2 The main worktree was measured before and after every state change

`E:\Ariya-Dev` (`ui-redesign` @ `bb47450`, 958 dirty, 0 staged) was fingerprinted with
`p13\fingerprint.ps1` (HEAD, branch, dirty-line count, staged count, SHA-256 of the whole
`--porcelain=v1` output) **before** creating the worktree and after each relocation:

```
BASELINE   HEAD=bb47450  DIRTY_LINES=958  STAGED_FILES=0  SHA256=38F0FF81…AEF9
AFTER create                                 unchanged
AFTER relocate #1 (nested tmp-p13-wt)        DIRTY 959  SHA256=9E1B103F…   ← REGRESSION, caught
AFTER relocate #2 (E:\p13-wt)                DIRTY 958  SHA256=38F0FF81…AEF9  ← RESTORED
```

### B.3 Why the worktree lives at `E:\p13-wt`, and the incident it exposed

Two environment facts forced this, and both are recorded because both are reusable lessons:

1. **A dot-prefixed worktree path breaks jest's web crawler.** Placed first at
   `E:\Ariya-Dev\.tmp-p13-wt` (the Phase 10/11 convention), the API suite ran fine but the web app's
   jest reported `656 files checked … testMatch … 0 matches`. The Phase 10/11 web gates had always
   run from `E:\Ariya-Dev\apps\web` (no dot segment), which is why this had never surfaced.
2. **A non-dot sibling directory becomes an untracked entry in the main worktree.** Renaming to
   `E:\Ariya-Dev\tmp-p13-wt` moved the fingerprint to `959 / 9E1B103F…` — the `.tmp*` ignore rule
   does not cover `tmp-p13-wt`, so `git status` in the MAIN worktree began reporting it. That is a
   real violation of the persistence constraint, and it was detected by the fingerprint rather than
   by assumption.

**Resolution:** the worktree now lives **outside the repository**, at `E:\p13-wt`, on the Phase 13
branch. The main worktree returned to its exact baseline fingerprint, verified again after the move,
and no tracked file, index entry, stash, reset or amend was ever touched on `ui-redesign`.

---

## C. What the repository actually showed

The audit snapshot was treated as a HYPOTHESIS LIST. Each item was re-checked against the real
source at `97e653b` before any edit; line numbers below are pre-edit, in
`apps/api/src/modules/correspondence/correspondence.service.ts` unless stated.

| # | Claim | Verified? | Evidence |
| --- | --- | --- | --- |
| §2.1 | multi-word queries collapse | **YES** | `needles = normalize(q).split(/\s+/).slice(0, 5)` then matched `needles[0]` **only** (l. 3382–3397) |
| §2.3 | wrong date column | **YES** | `dateFrom`/`dateTo` produced `createdAt: { gte, lte }` (l. 3428–3435) |
| §3 | `relevant` is not relevance | **YES** | DTO comment: *"default newest; `relevant` is the same today"*; service branched `oldest` vs newest only (l. 3476–3479) |
| §5 | BCC leak on the result card | **YES** | `projectSearchPage` selected `recipients` with **no `kind` filter** and mapped **every** row, resolving every user's name (l. 3472–3474, 3520–3528) — while `getLetterFor` masks BCC (l. 2189–2199) |
| §6.1 | preset drops the party | **YES** | `savePreset` stored `party?.id` from a `DirectoryMember`; `loadPreset` forced `party: null` |
| §6.2 | page length shown as total | **YES** | header rendered `toPersianDigits(items.length)`; the response had no total |
| §6.4 | single-occurrence highlight | **YES** | `highlight()` did one `indexOf` of the whole raw query |
| §6.6 | `scope` accepted and ignored | **YES** | DTO declares `scope`; `searchLetters` never read it (a comment mentioned it) |

Two claims were **NOT** confirmed, and were therefore not "fixed":

- **Confidential/tier isolation of the lists** is already enforced by `visibleLetterWhere`
  (`correspondence-visibility.ts`), which every read path shares — lists, bounded search,
  attachment/signature reads and the Global Search adapter. Nothing was changed there: the BCC
  defect was the only real hole, and it was in the **projection**, not the predicate.
- **No "tier" concept exists** in the correspondence schema. `NORMAL | CONFIDENTIAL | SECRET` is
  the whole classification axis. No code was invented for a tier the domain does not have.

---

## D. §2.1 — multi-word search (was: first word only)

`q` is normalized once by `tokenizeSearchQuery` (the module's existing `normalizePersianQuery`, so
the bounded search and the Global Search index agree on "the same word"), split on whitespace, and
bounded by `MAX_SEARCH_QUERY_TOKENS = 12`. The predicate is **AND across tokens, OR across the
searched fields**:

```ts
filters.push({
  AND: tokens.map((token) => ({
    OR: [
      { subject:      { contains: token, mode: 'insensitive' } },
      { letterNumber: { contains: token, mode: 'insensitive' } },
      { category:     { contains: token, mode: 'insensitive' } },
    ],
  })),
});
```

**Why 12 and not "all of them".** `q` is bounded at 200 characters by the DTO, but the AND-of-ORs
is not; twelve tokens is every realistic sentence and keeps the predicate's size an arithmetic
fact. The bound is a named export so a test asserts it.

**Why this is not a recall change beyond the defect.** Phase 12 matched a single token in one of
three fields; Phase 13 requires every token to appear in one of the SAME three fields. The searched
field set is unchanged, so no new data became searchable — only the conjunction the query implied.

**Tests.** `tokenizeSearchQuery`: splits in order; folds Arabic Yeh/Kaf and collapses ZWNJ exactly
as the index does (explicit `\u` codepoints); enforces the bound; `[]` for absent/blank input.

---

## E. §2.3 — the OFFICIAL date, on whole Tehran days (was: `createdAt` vs UTC midnight)

**Two defects, one fix.**

1. The filter bounded `createdAt` — the row's insertion time — not `letterDate`, the date the
   organization put on the letter. A search by «تاریخ نامه» answered a different question.
2. The web client converted the picked Jalali day into a **UTC midnight**
   (`isoFromJalali(...) + 'T00:00:00.000Z'`). The letter's date is stored as **00:00 Asia/Tehran**
   (`letterDateToInstant` → `jalaliWallTimeToInstant(..., 0, 0)`), i.e. `20:30Z` the previous day.
   A UTC-midnight bound is 3.5 hours from the boundary it meant to express, so even the CORRECT
   column would have been bracketed wrongly.

**Change.**

- The DTO's `dateFrom`/`dateTo` are now **Jalali `YYYY/MM/DD` keys**
  (`@Matches(JALALI_DATE_KEY_PATTERN)`) — the same wire shape `letterDate` and `scheduledAtDate`
  already use — not ISO instants.
- `buildLetterDateRange` maps each key through `jalaliDayRange` (the ONE place a Jalali day becomes
  an instant) to a **half-open** range: `gte = start of dateFrom`, `lt = start of the day AFTER
  dateTo`. Half-open is what makes `dateTo` include the whole named day and nothing of the next.
- The client sends `applied.fromKey` / `applied.toKey` verbatim; `isoFromJalali` is no longer
  imported.

**A draft carries no `letterDate`,** so a bounded search is a search among letters that STATE an
official date — which is what the field means. Documented in the DTO.

**Tests.** `buildLetterDateRange`: `1405/01/01` → `gte = 2026-03-20T20:30:00.000Z`, and
`lt` for the same day = `2026-03-21T20:30:00.000Z` (whole day included); empty → `{}`; a malformed
key throws rather than widening. Web spec: the picked day is sent as `dateFrom: '1405/07/15'`.

---

## F. §3 — REAL relevance ranking (was: newest-first wearing a relevance label)

`order=relevant` now ranks on evidence, not on recency. Because relevance is not a stored column it
cannot be an `ORDER BY` the database evaluates, so it is computed in process — and therefore
**bounded**, exactly as Global Search caps its merged candidate list:

- `relevanceOrderedPage` reads the newest `SEARCH_RELEVANCE_WINDOW = 200` matches with ONLY the
  scoreable columns;
- `rankLettersByRelevance` sorts them by `score desc, createdAt desc, id asc`;
- the page's DISPLAY columns are then read **for the returned slice only**, in one query, and
  re-ordered to the ranking — so a letter's `bodyHtml` is never loaded for a row that is not shown.

**The score** (`scoreLetterRelevance`, pure), with every weight a named constant in
`SEARCH_RELEVANCE_WEIGHTS`:

| Evidence | Weight |
| --- | --- |
| official number **equals** the query | 100 |
| official number **contains** the query | 60 |
| subject **contains** the query phrase | 50 |
| category **equals** the query | 30 |
| subject contains a token | 8 |
| number contains a token | 6 |
| category contains a token | 5 |

Those magnitudes are an ORDER OF EVIDENCE, not tuning: a code names one letter; a phrase in the
subject is stronger than the same words apart; and a subject word outranks a category word because a
category is a small closed vocabulary many letters share.

**Determinism is a contract, not a nicety.** `score → recency → id` makes the order TOTAL, which is
what lets resume-after-`cursor` paging work over a computed order: the client's existing "last id"
cursor is honoured by locating that id in the ranking and continuing after it. An id the ranking no
longer contains (the corpus changed between pages) restarts the page instead of silently returning
nothing.

**Honest limit, stated:** beyond the 200-newest window the order degrades to newest-first. That is
recorded here and in the code, in the same spirit as the documented offset caveat on Global Search.

**Tests.** exact number beats a subject hit; phrase beats words-apart; equal score → recency, then
id; a non-matching query keeps newest-first (a zero score reorders nothing); Persian/Arabic letter
folds match on both sides; and the ranking is deterministic under input permutation.

---

## G. §5 — BCC confidentiality at the API boundary

**The defect.** The result card projected every `LetterRecipient` row of every matched letter —
including `BCC` — with each recipient's resolved display name. `getLetterFor` deliberately masks
BCC, so the search page was the one surface that told a TO/CC recipient who was secretly copied. It
also **read** those identities from the database, so a mapper bug alone would have leaked them.

**The fix, in the shape of the rule it must not diverge from.** The page no longer carries
recipients in its main select. They are read by ONE extra query for the page's letters, through
`recipientBccWhere(scope)` — the SAME rule `getLetterFor` applies, expressed as a relation filter:

```ts
export function recipientBccWhere(scope: CorrScope): Prisma.LetterRecipientWhereInput {
  if (scope.canManage && scope.canReadConfidential) return {};   // entitled: every BCC row

  const allowed: Prisma.LetterRecipientWhereInput[] = [
    { kind: { not: 'BCC' } },               // everybody else's TO/CC rows
    { userId: scope.userId },               // my OWN bcc row (so my BCC status renders)
    { letter: { senderId: scope.userId } }, // the sender addressed it
  ];
  if (scope.canManage) allowed.push({ letter: { classification: 'NORMAL' } });
  return { OR: allowed };
}
```

- **Filtering happens in the DATABASE.** For a caller not entitled to it, a BCC identity is not
  "dropped by the mapper" — it is never read.
- `{}` is a REAL answer: the entitled-manager case. Every other caller receives an `OR` with at
  least three branches, so an unfiltered recipient set cannot arrive by omission.
- The three tiers are distinct and each is asserted.

**Tests.** `recipientBccWhere`: an ordinary caller gets the three branches and never `{}`; the
sender branch carries their own id; a manager without `confidential.read` still gets a FILTERED set
plus the `NORMAL`-classification branch; only a manager holding both entitlements receives `{}`.

**Not changed, and why:** the confidential/tier visibility of the lists is already
`visibleLetterWhere`, shared by every read path. Widening or narrowing it here would have changed the
whole module, and the defect was in the projection.

---

## H. §6 — the front-end / API contract

| Item | Before | After |
| --- | --- | --- |
| §6.1 preset party | stored a `DirectoryMember` object, restored `party: null` — the party was silently lost | `SearchForm` carries `partyId` + `partyLabel` (plain scalars); a preset round-trips both and `apply` sends `partyId` |
| §6.2 counts | header printed `items.length` as "results found" | the API returns `total` (a `COUNT` under the exact same predicate, visibility included) and the header prints it |
| §6.4 highlight | one `indexOf` of the whole raw query | every occurrence of every whitespace-separated word, longest-first, regex-escaped, case-insensitive |
| §6.6 `scope` | accepted, ignored | `scope=all` requires `correspondence.manage` or is refused with 403 — the WHERE already yields the manager's tenant-wide view, so the parameter's job is the ENTITLEMENT |
| §6 export | CSV date column used `sentAt ?? createdAt` | uses `letterDate ?? sentAt ?? createdAt`, the same official date the search filters on |

**Why changing the date WIRE FORMAT is not a silent break.** The DTO's
`@Matches(JALALI_DATE_KEY_PATTERN)` rejects anything that is not a `YYYY/MM/DD` key **at the
boundary**. An old client still sending an ISO instant gets a 400 — never a widened or silently
misinterpreted result set, which is the failure mode this phase exists to remove.

**Tests (web).** `CorrSearchView.p13.spec.tsx`: the server `total` is displayed (۱۲۳۴ while the page
holds one item); `alpha beta alpha` produces ≥3 `<mark>` nodes; a preset restores `partyId: 'u-9'`;
the picked Jalali day is sent as a key. The pre-existing ISO-bound assertion in
`CorrSearchView.spec.tsx` was updated to the new contract — it encoded the defect.

---

## I. §4 — archive/tracking: DEFERRED, with a read-only assessment

By operator decision (Option D) this phase adds **no** archive or tracking search filter, **no**
endpoint, and **no** test surface for them. What was read, and what it showed:

- **Archive is per user, per tenant.** `ArchiveFolder` (owner `ownerId`, `tenantId`, two-level tree)
  and `LetterArchive` (`@@unique([letterId, userId])`, `folderId`, `archivedAt`, `removedAt`).
  Unarchive sets `removedAt` and keeps the row — "a visible state, not a forgotten history".
- **Its search projection is already correctly scoped.** The Global Search adapter's `#f<entryId>`
  family indexes a folder NAME, and its `authorize` compares the entry's `userId` to the caller, so
  one user's folder name is never returned to another. That is the right shape and was left alone.
- **Tracking is an append-only event log.** `LetterTrackingEvent` with
  `CREATED | SENT | VIEWED | READ | REFERRED | REFERRAL_ACTED | CLASSIFICATION_CHANGED | ARCHIVED |
  UNARCHIVED`, an optional `actorId` (NULL = system, so a deleted actor's trace survives), an
  optional `recipientUserId`, `metadata`, and the read index `(letterId, createdAt, id)`. Reads are
  bounded by `MAX_TRACKING_EVENTS = 200`.
- **Concrete finding relevant to a future phase:** neither capability has any filter on
  `/correspondence/search` today, and a naive "archived: yes/no" filter would have to be scoped to
  the CALLER'S OWN `LetterArchive` row — not the letter's — or it would leak other users' filing
  decisions. That is a design decision, not a mechanical filter, which is a second reason it does
  not belong in this phase.

**Revisit in a separately scoped phase**, after core search semantics, ranking, BCC isolation and the
client contract are settled.

---

## J. Gates — commands and results

### J.1 API (`E:\p13-wt\apps\api`)

| Gate | Command | Result |
| --- | --- | --- |
| Typecheck | `node <repo>\node_modules\typescript\bin\tsc --noEmit -p tsconfig.json` | **clean** (no diagnostics) |
| ESLint | `node ..\..\node_modules\eslint\bin\eslint.js` on `correspondence.service.ts`, `dto/letter.dto.ts`, `correspondence.service.spec.ts` | **clean** (no output) |
| Focused spec | `jest src/modules/correspondence/correspondence.service.spec.ts` | **34/34 pass** (was 18; +16 new) |
| Module suite | `jest src/modules/correspondence` | **20 suites / 551 tests** — 550 pass, 1 contention flake (J.3) |

### J.2 Web (`E:\p13-wt\apps\web`)

| Gate | Command | Result |
| --- | --- | --- |
| Typecheck | `node <repo>\node_modules\typescript\bin\tsc --noEmit -p tsconfig.json` | **clean** |
| ESLint | `node ..\..\node_modules\eslint\bin\eslint.js` on `CorrSearchView.tsx`, `lib/correspondence-api.ts`, and both specs | **clean** |
| Correspondence UI suite | `jest src/components/correspondence/__tests__` | **6 suites / 62 tests — all pass** |

### J.3 The one non-green API test, and why it is not this phase's

`docx-text-extraction.spec.ts › extracts the canonical document through the real worker` failed with
`Exceeded timeout of 5000 ms`, only when the whole 20-suite module ran in parallel. Re-run **in
isolation**:

```
Test Suites: 1 passed, 1 total
Tests:       27 passed, 27 total
Time:        22.455 s
```

It is a **worker-startup timeout under CPU contention** (the test spawns a real extraction worker and
needs ~22 s of wall clock for 27 cases). It touches no file this phase changed, and it does not
reproduce alone. Recorded rather than silenced: it is a pre-existing flake, not a Phase 13 regression,
and it is NOT covered up by a raised timeout.

### J.4 Persistence

- Main worktree fingerprint before Phase 13 work: `958 / 0 / 38F0FF81…AEF9`.
- After all work: **identical**.
- No `git add .`/`-A`, no reset, no clean, no stash, no amend, no force-push anywhere.

---

## K. What remains (not done here, and not claimed)

1. **Real-PostgreSQL/pgvector E2E acceptance** for the new semantics: a disposable cluster with the
   correspondence schema applied through the repository's own migration chain, seeded with letters
   that (a) need two words to match, (b) carry `letterDate` on a known Tehran day, (c) tie on
   relevance, and (d) carry TO/CC/**BCC** recipients for two different callers. The BCC case is the
   one that most deserves a live proof rather than only a unit proof of the filter.
2. **`scope=all` 403** exercised end-to-end (manager vs. non-manager), since the unit suite pins the
   filter but not the HTTP status.
3. **Backfill / reconciliation** are unaffected by this phase (no projection shape changed), so their
   Phase 12 evidence still stands — but neither was re-run here.
4. **Commits.** See §L.

---

## L. Non-actions

- No development or production database was touched. The Phase 12 disposable cluster was not started.
- No file outside the Phase 13 worktree was modified. The `E:\Ariya-Dev` worktree is byte-for-byte
  fingerprinted as it was.
- No new dependency. No schema change. No migration.
- `parseDateBound` remains exported and tested, though the bounded search no longer uses it: removing
  a tested public helper would be an unrelated break in this phase.