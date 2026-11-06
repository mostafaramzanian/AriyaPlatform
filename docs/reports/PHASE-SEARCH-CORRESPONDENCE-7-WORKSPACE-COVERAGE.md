# PHASE SEARCH-CORRESPONDENCE-7 — COMPLETE CORRESPONDENCE WORKSPACE SEARCH COVERAGE

**Status: COMPLETE** (with two deliberate, documented deferrals — see §17).

| Item | Value |
| --- | --- |
| Baseline branch | `ui-redesign` |
| Baseline commit | `ecf3463f0d3170c104792bd7b07f35c09e3cf04e` (PHASE SEARCH-CORRESPONDENCE-6) |
| Phase commit | **`d2e96cd`** — `feat(correspondence): complete Global Search coverage of the workspace (PHASE SEARCH-CORRESPONDENCE-7)`, 9 files, +2205 / −28 |
| Module | `apps/api/src/modules/correspondence` + `apps/api/prisma/correspondence/schema.prisma` |
| Search source | `correspondence.letter` (UNCHANGED key, route, weight class, entitlement declaration) |
| New passage family | `${letterId}#f${archiveEntryId}` — the PERSONAL ARCHIVE (family 4 of 4) |

---

## 1. Executive summary

The previous six phases built ONE searchable entity — `correspondence.letter` — and made its metadata, body, attachment
file names, and the extracted text of TXT/CSV/PDF/DOCX attachments findable behind the module's own authorization
predicate. What they never asked is the question this phase asks: **can a user find a Correspondence record by the words
the workspace itself puts in front of them?**

The answer was no for four things, and this phase closes all four inside the EXISTING source — no new search source, no
new registry, no new permission, no second authorization system:

1. **The people on the letter.** An incoming card names its sender; a sent card names its recipients. Neither name was
   searchable, so "the letter Ahmadí sent me" could not be found by Ahmadí's name. The metadata passage now carries the
   sender's display name and the TO/CC recipients' display names, resolved through the module's existing identity port
   (`UserDirectoryContract`) — and **never a BCC name**, because `getLetterFor` masks BCC identities from every viewer
   except the sender.
2. **The two operational states the cards render as badges.** `urgency` and `classification` were not indexed at all, so
   «فوری» and «محرمانه» — words the user can literally read on the card — returned nothing. Both now project their
   display term, taken verbatim from the client's own `URGENCY_LABELS` / `CLASSIFICATION_LABELS`, and the DEFAULT member
   projects **nothing**, so the tenant's corpus does not acquire a universal word.
3. **The personal archive.** بایگانی is per-user (`LetterArchive.userId`) with per-user folder names, and a folder name
   is the only text the archive page shows. It was not searchable, so "the letters I filed under قراردادها" could not be
   found from Global Search. It is now the module's FOURTH passage family, authorized by the entry's own `userId`.
4. **The classification change lifecycle.** `changeClassification` moved a field that nothing projected, and no refresh
   hook existed. It has one now — without it, the index would keep answering «محرمانه» for a letter just declassified.

Everything else in the workspace was measured rather than assumed, and the answer is recorded one way or the other in
§3–§4: some areas were already covered (sent, inbox, drafts, attachments, body, status), one has no searchable
identifier to index at all (tracking), and two are deliberately deferred with their evidence and prerequisites written
down (referral notes, signature assets).

The phase also found and fixed one latent defect in the operator tooling: the reconciliation script's deep content check
selected every attachment column EXCEPT `fileName` and then passed `fileName` to the extractor — so the
type/extension-disagreement check ran on `undefined`. No tsconfig includes `scripts/`, which is why the type error never
surfaced.

**Proof, not claims.** 455 unit tests in the module (0 failures; 151 of them in the two search-source specs), and a
real-stack E2E run of **68/68** against the attested disposable cluster (`system_identifier =
7704644251246288933`) with its own isolated MinIO container and bucket, exercised through the real HTTP endpoint, real
PostgreSQL, real pgvector and the module's own authorization services.

---

## 2. Exact baseline

```
branch : ui-redesign
HEAD   : ecf3463f0d3170c104792bd7b07f35c09e3cf04e   (PHASE SEARCH-CORRESPONDENCE-6)
```

The working tree was already substantially dirty before this phase began (a long-standing pre-existing state: hundreds
of modified/untracked paths across `apps/api`, `apps/web`, `docs`, `scripts`). Nothing in that pre-existing set was
touched, staged or reverted. `git status --short` was captured before the first edit, and every file this phase changed
was verified to be `HEAD + only these hunks` (see §18).
---

## 3. Full Correspondence workspace inventory

Every area was read from the actual controller, service, Prisma schema and web route — never from a UI label.

| # | Area (Persian) | UI route | HTTP API | Authoritative owner |
| --- | --- | --- | --- | --- |
| 1 | نامه‌های ارسالی | `/home/correspondence/sent` | `GET /correspondence/sent`, `/sent/summary`, `PATCH /sent/:id/remove` | `Letter` (`senderId`) |
| 2 | صندوق دریافتی | `/home/correspondence` | `GET /correspondence/inbox`, `/inbox/unread-count`, `PATCH /inbox/:letterId/remove` | `Letter` + `LetterRecipient` |
| 3 | پیش‌نویس‌ها | `/home/correspondence/drafts` | `GET/POST /drafts`, `PATCH /drafts/:id`, `PATCH /drafts/:id/status`, `DELETE /drafts/:id`, `POST /drafts/:id/send` | `Letter.status` |
| 4 | کارتابل ارجاعات | `/home/correspondence` | `GET /inbox/referrals`, `GET /cartable/summary`, `POST /:id/referrals`, `GET /:id/referrals`, `PATCH /referrals/:id/status` | `LetterReferral` |
| 5 | بایگانی شخصی + پوشه‌ها | `/home/correspondence/archive` | `GET/POST /archive/folders`, `PATCH/DELETE /archive/folders/:id`, `GET /archive`, `/archive/summary`, `POST /:id/archive`, `DELETE /:id/archive` | `LetterArchive`, `ArchiveFolder` |
| 6 | رهگیری نامه | `/home/correspondence/[id]` | `GET /:id/tracking` | `LetterTrackingEvent` |
| 7 | طبقه‌بندی | detail + list badges | `PATCH /:id/classification` | `Letter.classification` |
| 8 | فوریت | composer + list badges | composer field | `Letter.urgency` |
| 9 | متن نامه | `/home/correspondence/[id]` | `GET /:id/content` | `Letter.bodyHtml` |
| 10 | پیوست‌ها | detail | `POST /attachments`, `POST /attachments/temp`, `GET /:id/attachments`, `GET /attachments/:id/download`, `DELETE /attachments/:id` | `LetterAttachment`, `LetterTempAttachment` |
| 11 | امضا | composer + `/signatures/me` | `POST /signatures`, `GET /signatures/me`, `POST /signatures/user/:userId`, `GET /signatures/:id/download`, `DELETE /signatures/:id`, `GET /letters/:letterId/signature` | `LetterSignature` |
| 12 | جستجوی درون‌ماژولی | `/home/correspondence/search` | `GET /correspondence/search`, `/search/stats` | `Letter` (own bounded search) |
| 13 | ارسال زمان‌بندی‌شده | drafts list | `ScheduledSendDispatcherService` | `Letter.status=SCHEDULED` |
| 14 | پیشخوان عملیاتی | `/home` | home-inbox source `CORRESPONDENCE` | `CorrespondenceService.listInbox` |

**There is no incoming/outgoing archive model, no archive registration number, no tracking number, and no dispatch
queue.** Those absences are not oversights in this document — they are the measured shape of
`apps/api/prisma/correspondence/schema.prisma` (models `Letter`, `LetterNumberCounter`, `LetterRecipient`,
`LetterReferral`, `LetterTrackingEvent`, `LetterAttachment`, `LetterSignature`, `LetterTempAttachment`, `ArchiveFolder`,
`LetterArchive`), and they decide several NOT-APPLICABLE rows below. In particular:

* **Incoming vs outgoing is not a column and must not become one.** It is a VIEWER-relative relation: the same letter is
  outgoing for its sender and incoming for its recipient. A single shared projection row cannot state it without lying to
  half its audience, so no direction token is indexed (the phase-2 decision, unchanged).
* **بایگانی has no "archive number, archive date, archive classification, archive location".** What exists is
  `LetterArchive{ letterId, userId, folderId, archivedAt, removedAt }` + `ArchiveFolder{ name, parentId }`. The only
  searchable text is the FOLDER NAME, which is what this phase indexes.
---

## 4. Coverage matrix

Legend — **covered-prior**: searchable before this phase · **implemented**: added here · **N/A**: no searchable
identifier/metadata exists · **deferred**: deliberately not indexed (§17).

| Area | Identity | Coverage before | Authorization (actual) | Lifecycle | Gap | Decision | Proving test |
| --- | --- | --- | --- | --- | --- | --- | --- |
| نامه‌های ارسالی | `Letter.id`, edge `senderId` | number, subject, category, status, body, file names, content | `visibleLetterWhere` participant branches | create/update/status/send/trash/restore | recipients' NAMES | **implemented** | e2e «finds an INCOMING letter by the SENDER's display name…»; unit «names the SENDER and the TO/CC recipients in ONE bounded metadata field» |
| صندوق دریافتی | `LetterRecipient` edge | same | `{ recipients: { some: { userId } } }` | delivery/mark/remove (unindexed) | sender NAME | **implemented** | e2e above + unit «projects the sender and the TO/CC names, and NEVER a BCC name» |
| پیش‌نویس‌ها | `Letter.status` | subject, category, status label, body | sender branch; `deletedAt: null` | create/update/status/delete/restore | none | **covered-prior** | existing e2e «shows the draft to its sender…» |
| کارتابل ارجاعات | `LetterReferral.id` | the parent LETTER (target is a participant) | referral branch; `listReferrals` reveals history only to sender/manager | create + status transitions | referral note/level are private | **deferred** (§17.1) | e2e «never indexes a REFERRAL instruction…» |
| بایگانی شخصی | `LetterArchive.id`/`userId`/`folderId` | nothing | **personal**: `LetterArchive.userId === actor` | archive/unarchive/rename/folder delete/trash | folder NAME | **implemented** (`#f`) | e2e «finds a letter by the PERSONAL FOLDER…»; unit «answers the passage to the user whose entry it is, and REFUSES it to everybody else» |
| رهگیری | `LetterTrackingEvent.id` | nothing | timeline for participants; actor names MASKED for non-senders | append-only | no tracking number exists | **N/A** (§17.2) | projection selects none of it |
| طبقه‌بندی | `Letter.classification` | nothing | badge visible to every viewer of the letter | `changeClassification` | label + hook | **implemented** | e2e «finds a letter by its CLASSIFICATION label, and still refuses it to a manager without the grant» |
| فوریت | `Letter.urgency` | nothing | as the letter | composer / `updateDraft` | label | **implemented** | e2e «finds a letter by the «فوری» badge…» |
| متن نامه | `Letter.bodyHtml` | full readable text | `activeVisibleLetterWhere` | edit/send/trash/restore | none | **covered-prior** | phases 2 & 6 suites |
| پیوست‌ها | `LetterAttachment.id` | file NAME + extracted CONTENT | parent + relation + eligibility | upload/detach/trash/restore | none | **covered-prior** | phases 3–6 suites |
| امضا | `LetterSignature.id` | nothing | owner-only listing; a letter's signature is a PNG | upload / attach at send | no authorized textual identity | **deferred** (§17.3) | — |
| جستجوی درون‌ماژولی | `Letter` | subject/number/body (module endpoint) | same predicate | — | n/a (other surface) | **N/A** | — |
| ارسال زمان‌بندی‌شده | `Letter.status=SCHEDULED` | status label «زمان‌بندی شده» | sender only | dispatcher | none | **covered-prior** | status-label unit test |
| پیشخوان عملیاتی | home-inbox item | preview only | recipient edges | — | n/a | **N/A** | — |
---

## 5. Existing search behaviour and what was already proven

Unchanged by this phase and re-verified by the full E2E run (68/68):

* One result CARD per letter (`aggregateEntityId`), however many passages matched, and counts computed after
  authorization (`apps/api/src/search/search.service.ts` — merge → authorize → compose → count);
* `correspondence-letter-number` identifier arm, Persian/Arabic digit folding, ZWNJ normalization;
* body text: every window indexed, no markup, no script/style/comment/hidden text;
* attachment file names (family `#a`), attachment content (family `#c`), PDF last-page coverage, DOCX last-cell-of-last-
  table coverage, macro-enabled DOCX refused by name;
* soft delete (`deletedAt`) withdraws every family and `restore` rebuilds them;
* tenant isolation by `tenantId`, and the confidential rule (participant yes; manager only with
  `correspondence.confidential.read`).

## 6. Concrete gaps discovered

| # | Gap | Evidence that it was a gap |
| --- | --- | --- |
| G1 | The sender's and recipients' display names were not indexed | `LETTER_SEARCH_SELECT` (phase 2) selected ten columns and no identity; a query «فرستنده آزمون» returned nothing, while the very same name is printed on the card (`CorrespondenceService.getLetterFor` → `projectLetter` + hydrated `sender`/`recipients`) |
| G2 | `urgency` and `classification` were not indexed | neither column was in the allowlist, and neither appeared in `letterSearchProjections`; the words «فوری» / «محرمانه» are rendered by `CorrBadges.tsx` from `URGENCY_LABELS` / `CLASSIFICATION_LABELS` |
| G3 | The personal archive's folder names were not indexed, and no passage family existed for a per-user relation | `LetterArchive` is per-user and was read by nothing in the adapter; the archive page groups by folder name and its own `q` filter only matches subject/letter number (`CorrespondenceService.listArchive`) |
| G4 | `changeClassification` had no projection hook | it updated `Letter.classification` and wrote a tracking event, but never refreshed the projection — invisible while nothing projected the field, a stale-answer defect the moment G2 was closed |

## 7. Architecture decisions

### 7.1 Extend `correspondence.letter` — decision and reasons

**Every gap was closed inside the EXISTING source.** The gate in the phase brief (§11) asks three questions per
candidate entity, and the answers were:

* *Same Letter entity or filtered workspace view?* — Yes for all three. The sender/recipient names, urgency,
  classification and archive membership are all properties of `Letter` (or of a per-user filing view of it), shown on the
  same detail page and the same cards, reached by the same route `/home/correspondence/:id`.
* *Independent entity with independent search value?* — `LetterArchive` is a personal filing view of a Letter, not a
  record with its own page: it has no detail route, no title of its own, and its only user-facing representation is the
  letter's row in the archive list. It is exactly the case the brief says must NOT become a source.
* *Distinct authorization?* — Yes, and that is why it needed a new PASSAGE FAMILY rather than a new source: the rule
  (`entry.userId === actor`) is expressible inside the existing `authorize` batch, next to the attachment rule, with one
  extra statement for the whole candidate set.

**Consequences: no new source key, no second registry, no new descriptor field, no new permission, no new route, no
frontend change.** The source still declares one key (`correspondence.letter`), one route template, one weight class, one
identifier format, and no entitlement requirement.

### 7.2 The new passage family, and why its selector is the ENTRY id

```
${letterId}#f${archiveEntryId}
```

* **Alphabet-disjoint from the other three**: body selectors are 1–3 digits, `a…` is a file name, `c…_n` is a content
  window, `f…` is an archive entry. `parseLetterPassageId` therefore cannot misroute any of them, in either direction.
* **The ENTRY, not the folder**: `LetterArchive` is UNIQUE per `(letter, userId)`, so a re-archive MOVES the entry instead
  of creating a second row, and the entry id is stable for the life of the relation. An id built from the folder NAME
  would turn a rename into a withdraw+recreate pair with a hole in the middle.
* **One passage per entry**, carrying the folder name ALONE: no subject, no number, no «بایگانی» prefix (a generic word
  would make every archived letter in the tenant answer it).
* **An entry with no folder mints nothing** (`removedAt` set, or `folderId` null) and is PRUNED, because a passage
  claiming a folder name that no longer applies is precisely the stale row `authorize` would then have to refuse on every
  search.

### 7.3 Why the people field is ONE bounded field

`MAX_SEARCH_CONTENT_FIELDS` is 8 and the platform refuses an over-numerous record WHOLESALE (which would drop this
source's whole answer for that letter). A recipient list spread over fields would break exactly when a letter had enough
addressees — a data-dependent, silent failure. The names are therefore joined into one field, sliced to
`MAX_SEARCH_CONTENT_FIELD_LENGTH`, de-duplicated (a letter addressed to its own author), and the four metadata fields are
joined by it: `number, subject, category, status, urgency, classification, people` = 7 fields, +1 for the body passage =
8, which is the bound. Blank parts are DROPPED, so a draft with no number and default states carries 2 fields, not 7.
---

## 8. Field allowlist and exclusion rationale

### 8.1 What is now indexed (per family)

| Family | Passage id | Indexed text | Source of the text |
| --- | --- | --- | --- |
| metadata (`#0`) | `${letterId}#0` | letter number · subject · category · status label · **urgency label** · **classification label** · **sender + TO/CC names** | `Letter.letterNumber/subject/category/status/urgency/classification` + `UserDirectoryContract.findProfiles` |
| body (`#1…`) | positional | readable body text, one window per 2 000 chars | `extractLetterBodyText(Letter.bodyHtml)` |
| file name (`#a…`) | `${letterId}#a${attachmentId}` | the file's display name | `LetterAttachment.fileName` |
| content (`#c…`) | `${letterId}#c${attachmentId}_${n}` | extracted document text | the extractor (phase 4/5/6) |
| **archive (`#f…`)** | `${letterId}#f${entryId}` | **the personal folder name, alone** | `ArchiveFolder.name` via `LetterArchive.folderId` |

### 8.2 What is deliberately NOT indexed, and why

| Excluded | Reason (measured, not stylistic) |
| --- | --- |
| **BCC recipients' names** | `getLetterFor` masks BCC identities from every viewer except the sender (and an entitled manager on an ordinary letter). The projection is ONE shared row per tenant-letter, so indexing a BCC name would tell a TO recipient whom else the letter reached. The recipient read filters `kind: { in: ['TO','CC'] }` **in the database**, so a mapper bug cannot leak one either. |
| `senderId`, `tenantId`, attachment ids, entry ids | identity/passage keys, never text. `senderId` is selected only to resolve a NAME; it is not indexed. |
| National identifiers, phones, addresses, credentials | do not exist on `Letter` and are not selectable through this adapter's allowlists. |
| `lastSendError`, `sendAttempts`, `sendKey`, `lastSendAttemptAt` | server diagnostics and idempotency keys; `lastSendError` can carry a driver message. |
| `LetterSignature.storageKey` / signature bytes | object path and binary material; never selected by any search path. |
| `LetterTrackingEvent` rows (types, actor ids, metadata) | the timeline already masks actor names for non-senders, and no tracking NUMBER exists to search by (§17.2). Indexing event types would let a TO recipient discover a referral that `listReferrals` hides from them. |
| `LetterReferral.instruction`, `level`, from/to pairs | private side-channel between referrer and target (§17.1). |
| `Letter.category` free text | **is** indexed (prior phase) — it is author-written and shown in the list. |
| a generic «نامه»/«مکاتبات»/«بایگانی» token on every row | would make the module name a query that returns everything; the phases have rejected this since phase 2 and it stays rejected. |
| direction (incoming/outgoing) | viewer-relative (§3); a single shared row cannot state it truthfully. |

## 9. Authorization model and evidence

The authoritative services remain the ONLY source of truth; `SearchDocument` is never consulted for a decision.

### 9.1 The letter predicate (unchanged, shared)

`apps/api/src/modules/correspondence/correspondence-visibility.ts` → `visibleLetterWhere` / `activeVisibleLetterWhere`:

```
tenantId = scope.tenantId AND ( deletedAt IS NULL ) AND (
     senderId = me
  OR recipients.some(userId = me)          -- TO / CC / BCC rows
  OR referrals.some(toUserId = me)         -- referral target
  OR (canManage AND classification IN (...) )   -- tenant manager; confidential needs confidential.read
)
```

`visibleLetterWhere` is the same function `CorrespondenceService.visibleLetterWhere`,
`resolveViewerEdge`, the attachment service and the signature service use. A letter's own page and Global Search cannot
drift because they execute the same predicate.

### 9.2 Per-family additional facts

| Family | Additional authoritative fact, re-read on EVERY search | Where |
| --- | --- | --- |
| body | none (the parent is the whole question) | `authorize` |
| file name | the `LetterAttachment` row still exists **and** `attachment.letterId === passage.letterId` **and** the name still yields text | `authorize` → `attachmentsByIds` |
| content | the above **plus** `attachmentContentEligibility({ mimeType, size })` re-derived from the row | `authorize` |
| **archive** | the `LetterArchive` row exists **and** `entry.letterId === passage.letterId` **and** **`entry.userId === scope.userId`** **and** `letterArchiveSearchText(entry) !== null` (not unarchived, not root) | `authorize` → `archivesByIds` |

`scope.userId` comes from `RequestContextService` (never from the request body) and `scopeFor` refuses the batch when the
context identity disagrees with the platform's actor claim, or when either tenant is missing.

### 9.3 Why an archive passage cannot leak another user's folder

1. The projection writes one row per entry per letter, whoever owns it (a system operation).
2. `authorize` compares `entry.userId` with the CONTEXT actor for every candidate, and drops non-matches.
3. The platform counts **after** authorization (`search.service.ts`: candidates → `authorize` → compose → `count` /
   `sourceCounts` / `hasMore`), so a dropped passage cannot appear in a count, a source count or `hasMore`.
4. E2E proves it end-to-end: the sender of the very letter (who may read it) queries the recipient's folder name and gets
   the letter **not** in the result list, while the recipient gets it — and each user's own folder query works, so the
   family is demonstrably indexed rather than globally suppressed.

### 9.4 Entitlements unchanged

`correspondence.manage`, `correspondence.confidential.read`, `correspondence.confidential.manage` are neither added to,
removed from, nor re-declared by this phase. The classification label is indexed but is **not** an entitent: a manager
without `confidential.read` still cannot reach a محرمانه letter, whatever the index says (proved by E2E).
---

## 10. Identifiers and Persian search quality

### 10.1 Identifiers

**No new identifier format was added, and none was needed.** The module has exactly ONE identifier — the official letter
number `AR-{Jalali year}-{5 digits}`, minted by `LetterNumberService` — and the source already declares
`identifierFormats: ['correspondence-letter-number']` with the platform's single extractor (`LETTER_NUMBER_PATTERN` in
`apps/api/src/search/query-identifiers.ts`). There is:

* **no archive number** (بایگانی has folders, not registration numbers),
* **no tracking number** (`LetterTrackingEvent` has a type enum and an optional json `metadata`, no reference column),
* **no external registration reference** (`Letter` has no `externalNumber`/`registryNumber`).

Inventing one would have created an identifier that no producer mints — exactly what the platform's closed format set
exists to prevent. Persian/Arabic digit folding and ZWNJ normalization therefore continue to apply to the letter-number
path unchanged (existing E2E «normalizes Persian spelling… Persian digits find the number»).

### 10.2 What the new tokens do to Persian quality

* The **three non-default urgency labels** and the **two non-default classification labels** are the client's own strings
  (a unit test reads `apps/web/src/lib/correspondence-api.ts` and asserts the maps have not drifted). They are short
  common Persian words already in the corpus vocabulary, so they add no new ambiguity class.
* The **default members project nothing**, so the tenant's corpus does not gain «عادی» as a word that matches everything.
* **People names** are `firstName + ' ' + lastName` from the platform identity port — the same string the module renders
  on the card. Persian Yeh/Kaf and ZWNJ are folded by the platform's ONE pipeline on both sides (index and query), so
  «پیمان‌ها» and «پیمانها» reach the same token.

### 10.3 Positive / negative / ambiguous — what was measured, and with which provider

| Class | Query | Actor | Measured result |
| --- | --- | --- | --- |
| Positive (people) | sender's display name | recipient | letter returned, lexically matched |
| Positive (people) | recipient's display name | sender | letter returned |
| Negative (people) | sender's display name | same-tenant stranger | **no** correspondence result, `count = 0` |
| Negative (people) | BCC addressee's name | TO recipient | letter **not** in results (the passage does not exist) |
| Positive (state) | «فوری» | recipient of an URGENT letter | that letter returned; a NORMAL letter **not** returned |
| Positive (state) | «محرمانه» | participant of a CONFIDENTIAL letter | returned |
| Negative (state) | «محرمانه» | manager **without** `confidential.read` | letter **not** returned |
| Positive (archive) | folder name | the user who filed it | returned, lexically matched |
| Negative (archive) | the same folder name | the letter's SENDER (who may read the letter) | **not** returned |
| Negative (archive) | a colleague's folder name | the other user | **not** returned |
| Lifecycle (archive) | folder name after unarchive | owner | **not** returned |
| Lifecycle (archive) | renamed folder | owner | new name matches, old name does not |
| Negative (referral) | referral instruction text | TO recipient | letter **not** returned |
| Positive (referral) | the letter's subject | referral target | letter returned (existing behaviour, the positive control) |

**Honest scope of the measurement.** The E2E harness uses a DETERMINISTIC embedding provider (a local server on port 4653
mapping text to fixed concept dimensions), exactly as phases 2–6 did. It proves *pipeline* behaviour — that a passage
exists, is indexed, is reachable and is authorized — repeatably. It does **not** prove commercial-provider semantic
quality, and this report makes no such claim. A visible consequence, recorded because it shaped the assertions: a query
the deterministic provider does not recognize (an invented name, say) can return a *noisy* semantic neighbourhood, so
every negative assertion is scoped to the **entity id** (`not.toContain(letterId)`) rather than to "empty result set".
That is also the honest real-world claim: what must never happen is the letter appearing.
---

## 11. Lifecycle and projection consistency

### 11.1 Mutation → hook map (verified against the service source)

| Mutation | Hook | Effect on the index |
| --- | --- | --- |
| `createDraft` | `refreshLetterProjection` | metadata + body |
| `updateDraft` (subject/body/category/urgency/recipients) | `refreshLetterProjection` | full rebuild, incl. people |
| `changeStatus` (READY_TO_SEND / DRAFT / CANCELLED) | `refreshLetterProjection` | status label |
| `sendDraft` (number minted, recipients delivered) | `refreshLetterProjection` | number + people + status |
| `deleteDraft` (soft delete) | `discardLetterProjection` | **all four** families withdrawn |
| trash **restore** (`CORRESPONDENCE_DRAFT` handler) | `refreshLetterProjection` | all four rebuilt |
| **`changeClassification`** | **`refreshLetterProjection` (new)** | classification label |
| **`archiveLetter`** | **`refreshLetterProjection` (new)** | archive passage minted for that user |
| **`unarchiveLetter`** | **`refreshLetterProjection` (new)** | archive passage pruned |
| **`renameArchiveFolder`** | **`reprojectFolderLetters` (new)** | folder name re-written for every filed letter |
| **`deleteArchiveFolder`** | **`reprojectFolderLetters` (new)** | folder passages pruned for every filed letter |
| `markLetter`, `createReferral`, `updateReferralStatus`, `removeInboxItem`, `removeSentFromList` | (none) | nothing projected changes |
| attachment upload / detach | `refreshLetterSearch` / `withdrawAttachmentPassages` | families `#a` / `#c` |

A unit test pins the COUNT of call sites (8 refreshes, 1 discard, 2 folder-mutation pairs) so a future edit that adds a
projected field without a hook fails a test rather than silently going stale.

### 11.2 Ordering, idempotence, failure semantics

* Every hook runs **after** the authoritative commit; a rolled-back transaction projects nothing.
* Every hook **never throws** into the business call; a failed projection is a stale cache entry that `authorize`
  neutralizes (it re-reads the row) and that reconciliation reports.
* Identity is stable (`#0`, `#a<id>`, `#c<id>_<n>`, `#f<entryId>`), so a re-projection is an idempotent upsert, not an
  append (proved by E2E «re-indexes the new families idempotently…» and by the passage-identity unit suite).
* Pruning happens only when every projection in the batch succeeded, so a transient failure cannot destroy a valid
  projection.
* Folder fan-out is bounded by `MAX_ARCHIVE_FOLDER_REPROJECTION = 500`, deterministic in order, and logs what the
  operator's backfill has to finish.

### 11.3 A case that cannot happen through HTTP, and is handled anyway

`LetterArchive` rows are only created for SENT letters (`archiveLetter` refuses a non-SENT status), and `deleteDraft`
only trashes DRAFT/CANCELLED rows — so a trashed letter can never hold an archive entry today. `discard` still reads and
names the archive family, because "unreachable today" is not a property a lifecycle should be built on; the unit suite
pins that both owners' entry ids are withdrawn.

---

## 12. Backfill and reconciliation changes

### 12.1 Backfill (`src/modules/correspondence/letter-search-backfill.cli.ts`)

The command applies "the incremental path in bulk", so the new families are rebuilt by construction — but the graph it
boots had to change: it now imports `UserDirectoryModule`, because a run **without** the identity port would rebuild every
other token of every letter while silently DROPPING the sender/recipient names a lifecycle write had already written — an
index worse than the one it replaced. The port stays `@Optional()` in the adapter (a process with no identity database
must still boot, project and report), and the CLI now binds it.

Flags, exit codes (0 finished / 1 failed), dry-run, keyset pagination, `--tenant`, `--batch`, `--max` and `--no-content`
are unchanged; no business operation is dispatched and no letter content is printed.

### 12.2 Reconciliation (`scripts/reconcile-correspondence-letter-search.ts`)

Extended with the fourth family, in the same shape as the other three:

* one statement per page for `LetterArchive` (`id`, `letterId`, `folderId`, `removedAt`, `folder.name`);
* `expectedArchivePassageIds` derives an id only for entries that still name a folder — unarchived and root entries are
  expected to be ABSENT, and a diagnostic that expected them would report a permanent false finding;
* new finding label **`missing archive passage`**, so the operator repairs the right letter;
* stale/removed entries surface through the existing `stale or orphan passage` check, because their id is no longer
  expected;
* exit codes unchanged (0 reconciled, 2 divergence, 1 check failed), no text is printed.

**Defect found and fixed (in a phase-owned file):** the deep content check (`--content`) selected
`{ id, letterId, mimeType, size, storageKey }` and then passed `attachment.fileName` to `extractAttachmentContent`, which
uses that name to refuse a file whose declared type and extension disagree. The column was never selected, so the
comparison ran on `undefined`. `fileName: true` is now selected. No tsconfig includes `scripts/`, which is why `tsc` had
never flagged it; the phase's own type-check of the script (via a temporary tsconfig) reported this and nothing else.
---

## 13. E2E scenario matrix and measured results

Command (from `apps/api`, with the isolated MinIO and the pinned cluster identity in the environment):

```
node --experimental-vm-modules ../../node_modules/jest/bin/jest.js --config ./jest-e2e.json \
  --runInBand test/correspondence-search-source.e2e-spec.ts --json --outputFile=<tmp>
```

**Result: 68 tests, 68 passed, 0 failed** (60 pre-existing + 8 added by this phase).

| # | Scenario | Assertion | Result |
| --- | --- | --- | --- |
| 1 | Authorized recipient finds an incoming letter by the SENDER's display name | `letterResults` contains the letter | PASS |
| 2 | Authorized sender finds it by a RECIPIENT's display name | contains the letter | PASS |
| 3 | Same-tenant stranger using the same name | no correspondence result, `count = 0` | PASS |
| 4 | BCC addressee's name is not indexed | the TO recipient's query does **not** return the letter | PASS |
| 5 | BCC addressee is still a participant (positive control) | the letter is found by its subject | PASS |
| 6 | «فوری» finds the URGENT letter | contains it | PASS |
| 7 | «فوری» does not retrieve a NORMAL letter | does not contain it | PASS |
| 8 | «محرمانه» finds the confidential letter for a participant | contains it | PASS |
| 9 | «محرمانه» does not hand it to a manager without `confidential.read` | does not contain it | PASS |
| 10 | Folder name finds the letter for the user who filed it | lexical match on that letter | PASS |
| 11 | The same folder name does not answer for the LETTER'S SENDER | does not contain the letter | PASS |
| 12 | A colleague's folder name does not answer for another user | does not contain the letter | PASS |
| 13 | The colleague's own folder name does answer for them | lexical match | PASS |
| 14 | Unarchive withdraws the folder token | does not contain the letter | PASS |
| 15 | Rename moves the token | new name matches lexically; old name matches nothing | PASS |
| 16 | Re-archive restores the token | new name matches | PASS |
| 17 | Referral target finds the parent letter by its subject (positive control) | contains the letter | PASS |
| 18 | Referral INSTRUCTION text is not indexed | the TO recipient's query does not return the letter | PASS |
| 19 | …and not for the referral target either | does not contain the letter | PASS |
| 20 | The new families re-index idempotently | passage count stable across two refreshes; ≥1 archive passage; the archive passage carries the folder name and neither the subject nor the number | PASS |

Assertion-design note: negatives are scoped to the letter id (§10.3). `count`, `sourceCounts`, `hasMore` and the page all
derive from the authorized+composed set, which the existing suite already pins for the stranger case («gives a
same-tenant stranger NOTHING: no result, no count, no source count» — still green).

## 14. Database and MinIO safety evidence

Before any write:

| Check | Value |
| --- | --- |
| Container | `aria-e2e-postgres-verify` (image `pgvector/pgvector:pg16`), bound to `127.0.0.1:5545` only |
| `pg_control_system().system_identifier` | **7704644251246288933** — the pin attested in phase 6 |
| Server | `PostgreSQL 16.15 (Debian 16.15-1.pgdg12+1)` |
| Databases | `core_db, cms_db, correspondence_db, hr_db, commerce_db, production_db, finance_db, observability_db, inventory_db` — the E2E set, nothing else |
| Harness attestation | `E2E_PG_EXPECTED_SYSTEM_ID=7704644251246288933` exported for the run; `test/global-setup.ts` refuses to migrate/seed/tear down unless the resolved identifier matches |
| Migration target seen in the run log | `PostgreSQL database "hr_db" … at "localhost:5545"` — the disposable cluster, not 15433 / 5433 |
| Protected clusters touched | **none**: `ariya-dev-postgres` (15433) and `aria-erp-postgres` (5433) appear in no URL of this run |

Object storage:

* a DEDICATED container `aria-e2e-minio-corr7` (`minio/minio:RELEASE.2025-07-23T15-54-02Z`) with its own volume
  `aria-e2e-minio-corr7-data`, bound to `127.0.0.1:19100/19101`;
* `MINIO_BUCKET=aria-e2e-corr7`, overridden in the process environment so the harness could not fall back to the dev
  bucket (`aria-erp-dev` on 19000) that `.env.e2e` declares by default;
* before cleanup `ls -1R /data/aria-e2e-corr7` → **empty** (the suite's `afterAll` deleted every object it uploaded);
* cleanup: `docker rm -f aria-e2e-minio-corr7` and `docker volume rm aria-e2e-minio-corr7-data` both succeeded; no
  `aria-e2e-minio-corr7*` container or volume remains.

Fixtures: two synthetic tenants (`corr-search-a-<runId>`, `corr-search-b-<runId>`), synthetic users, letters, folders,
archives and a referral — all namespaced by `runId`. The suite deletes its own `SearchDocument` rows
(`split_part(sourceId,'#',1)` = its letter ids), its `TrashItem`s, its letters (cascading to recipients, attachments,
referrals, tracking events and archive entries), its users, its role grants and its tenants. DB data was left in place for
inspection, as the harness does by design.
---

## 15. Unit, E2E, TypeScript, lint, formatting and diff-check results

| Gate | Command | Result |
| --- | --- | --- |
| Module unit suite | `jest src/modules/correspondence` | **455 tests, 0 failed** (baseline 436 → +19) |
| `letter-search-source.service.spec.ts` | same run | **114** (baseline 100 → +14) |
| `letter-search-passages.spec.ts` | same run | **37** (baseline 32 → +5) |
| Correspondence real-stack E2E | `jest --config jest-e2e.json test/correspondence-search-source.e2e-spec.ts` | **68 / 68 passed** |
| Backend TypeScript | `tsc --noEmit -p apps/api/tsconfig.json` | **clean** |
| Reconciliation-script TypeScript | `tsc -p <temporary tsconfig including scripts/>` | **clean** after the `fileName` fix (that defect was the only error reported before it) |
| ESLint (8 changed files) | `eslint <files>` | **clean** |
| Prettier (8 changed files) | `prettier --check <files>` | 6 clean; 2 fail for **pre-existing** reasons (below) |
| `git diff --check` (phase files) | scoped to the 8 files | **clean** (exit 0) |

Prettier detail, measured rather than assumed. `correspondence.service.ts` and
`test/correspondence-search-source.e2e-spec.ts` fail `prettier --check` — and they failed identically **before** this
phase: extracting the exact `HEAD` blobs of those two files plus `pdf-text-extraction.ts` (an untouched control) and
running `prettier --check` on them reports all three. The causes are a mixed line-ending regime in the repository (the
e2e file is stored CRLF; prettier defaults to `endOfLine: "lf"`) and pre-existing trailing-comma style in
`correspondence.service.ts` that the config (`trailingComma: "es5"`) rejects. Reformatting either would rewrite hundreds
of untouched lines, which this phase refuses to do. Every other changed file IS prettier-clean, and all of this phase's
own code follows the style of the file it lives in.

The full-repository `git diff --check` output (from the pre-existing dirty tree — a messaging phase report,
`.env.example`, a Prisma schema) is unrelated to these files, which is why the check is reported scoped.

---

## 16. Known limitations and explicitly unclaimed capabilities

* **Text boxes in DOCX remain unindexed** (phase 6's declared limitation, unchanged).
* **XLSX, and every format other than TXT/CSV/PDF/DOCX, remains unindexed.** This phase added no extractor.
* **Names are denormalized text in the index.** If a person is RENAMED in the identity database, letters already
  projected keep the OLD name until they are re-projected (a letter edit, or the operator backfill). That is inherent to
  indexing a name at all; the repair is the documented backfill, and reconciliation compares ids, not names. Not claimed
  otherwise.
* **A deleted identity keeps its historical name in existing projections** until re-projection — the same rule the module
  applies when rendering (`unknownUserProfile`), so a card and an index entry can briefly disagree after a purge.
* **Folder renames are bounded** at `MAX_ARCHIVE_FOLDER_REPROJECTION` (500 letters) per request; beyond that the tail is
  left to the backfill and the log line says so.
* **No production-readiness claim.** Acceptance ran against a disposable cluster with a deterministic embedding provider;
  index size, cost and commercial provider quality are unmeasured here.
* **HNSW index selection, query plans and production-scale latency** were not measured and are not claimed.
* **The module's own `/correspondence/search` endpoint was not extended** — it is a different surface with its own
  filters, and this phase's mandate is Global Search.
---

## 17. Deferred work, with precise reasons and prerequisites

### 17.1 Referral metadata (ارجاع) — DEFERRED, deliberately not indexed

**Why not indexed.** `LetterReferral.instruction` carries private instructions ("دستور"), and `listReferrals` /
`getReferralFor` reveal a referral only to its two parties (the sender and a manager see the full history; any other
participant sees only their own rows). The letter projection is ONE shared row per tenant-letter, so a referral token
placed there becomes visible to EVERY viewer of the letter — a disclosure the module's own endpoints refuse. Doing it
correctly would need a per-user family keyed on `LetterReferral`, authorized by `fromUserId === actor || toUserId === actor
|| sender || canManage`.

**Why it is not worth doing now.** The search value is low: the cartable already lists referrals, no referral identifier
exists to type, and level words («بررسی/اجرا») are ordinary body words. The disclosure surface is high: who referred a
letter to whom, and the note itself. So this phase *proves the negative* instead — E2E shows the instruction text is
indexed for neither the TO recipient nor the referral target, while the letter remains findable by its own subject.

**Prerequisite if it is ever wanted:** a written product decision that referral level and from/to identity may be
disclosed to the referral target only; then a family `#r<referralId>` (the marker is still free), its `authorize` branch,
discard/withdraw coverage, and lifecycle hooks on `createReferral` / `updateReferralStatus`.

### 17.2 Tracking (رهگیری) — NOT APPLICABLE

`LetterTrackingEvent` has `type`, `actorId`, `recipientUserId`, `metadata` (json) and `createdAt`. There is **no tracking
number, no delivery reference, no external reference** — nothing a user could type. Indexing event TYPES would be worse
than useless: a `REFERRED` event would tell a TO recipient that the letter was referred, which `listReferrals` hides from
them, and `getTracking` already masks actor names from non-senders. Nothing is indexed, and the projection selects no
tracking column at all.

### 17.3 Signature (امضا) — DEFERRED

`LetterSignature` is a PNG the owner reuses across letters (`fileName`, `mimeType`, `size`, `storageKey`), attached via
`Letter.signatureId`. Its only potential searchable text is the owner's own file name, and its ONLY authorized reader is
the owner (`GET /signatures/me`); a rendered signature on a letter is an image, not text. Indexing it would put a personal
asset's name into a shared row for no search benefit. `signed: boolean` in list DTOs is a derived per-letter flag, not an
identifier. Not indexed.

### 17.4 Recommended next phase

Only after this coverage is accepted: **XLSX extraction** is the natural next increment on the same pipeline — the OOXML
package reader from phase 6 already walks the ZIP central directory, so a spreadsheet needs a part reader plus a
cell-text walker under the same bounded-inflate discipline. **OCR** for scanned PDFs is a separate, heavier concern
(provider choice, cost, derived-text storage, PII). No further Correspondence search source is justified by the current
schema.

---

## 18. Changed files and commit

Changed (8 files + 1 new report):

| File | Nature |
| --- | --- |
| `apps/api/src/modules/correspondence/letter-search-passages.ts` | `#f` archive family: mint / parse / bulk-id, and the 4-way dispatcher |
| `apps/api/src/modules/correspondence/letter-search-source.service.ts` | urgency + classification labels, people resolution through `UserDirectoryContract`, archive read/authorize/prune/discard, `LETTER_ARCHIVE_SEARCH_SELECT`, `LETTER_RECIPIENT_SEARCH_SELECT`, `LetterSearchRelatedFacts` |
| `apps/api/src/modules/correspondence/correspondence.service.ts` | `MAX_ARCHIVE_FOLDER_REPROJECTION`, `archiveFolderLetterIds`, `reprojectFolderLetters`, and 5 new lifecycle hooks (archive, unarchive, rename, folder delete, classification) |
| `apps/api/src/modules/correspondence/letter-search-backfill.cli.ts` | binds `UserDirectoryModule` so a backfill cannot strip the name tokens |
| `apps/api/scripts/reconcile-correspondence-letter-search.ts` | archive family expected-ids + `missing archive passage` finding; `fileName` select defect fixed |
| `apps/api/src/modules/correspondence/letter-search-passages.spec.ts` | +5 tests (family grammar, malformed, dispatcher disjointness, bounds) |
| `apps/api/src/modules/correspondence/letter-search-source.service.spec.ts` | +14 tests (labels, people, BCC exclusion, archive mint/prune/authorize/discard, hook counts) |
| `apps/api/test/correspondence-search-source.e2e-spec.ts` | +8 real-stack tests |
| `docs/reports/PHASE-SEARCH-CORRESPONDENCE-7-WORKSPACE-COVERAGE.md` | this report (new) |

Staging discipline: `git status --short` and `HEAD` were recorded before the first edit; every modified file was verified
to be `HEAD + only this phase's hunks` (`git diff` shows insertions only for `correspondence.service.ts`, and the small
deletion counts elsewhere are the four intentional line replacements). No pre-existing modification was staged, and no
destructive git command (`reset --hard`, `clean -fd`, `stash`, `add .`, `checkout -- .`) was used. One single-file
`git checkout --` was used on `correspondence.service.ts` **after** a `prettier --write` reformatted 190 pre-existing
lines in it; the file was then rebuilt from `HEAD` plus this phase's five edits, restoring the intended `99 insertions /
0 deletions` diff.

Commit: **`d2e96cd`** on `ui-redesign` —
`feat(correspondence): complete Global Search coverage of the workspace (PHASE SEARCH-CORRESPONDENCE-7)`
(9 files, +2205 / −28). Verified after the fact with `git show --stat` and `git status --short` scoped to every path this
phase touched: nothing outside the nine files is in the commit, and every one of the nine is clean afterwards.

Remaining pre-existing workspace state: unchanged and reported in §2 — hundreds of modified/untracked paths across the
repository, plus a set of `.tmp-*` scratch files from earlier phases, all deliberately left untouched. Within the
correspondence module specifically, four files remain modified and **were not touched, staged or reverted** by this
phase: `correspondence.controller.ts`, `correspondence-signature.service.ts`, `correspondence-inbox.source.ts`,
`dto/letter.dto.ts`. They are read-only inputs to this phase's analysis and belong to whatever work produced them.
---

## 19. Operational rollout instructions

1. **Verify the target database.** Resolve `pg_control_system().system_identifier` for every `*_DATABASE_URL` you are
   about to touch and confirm it is the intended environment. Do not run because a host name looked right.
2. **Dry run.** `npm run search:backfill:correspondence -- --tenant=<uuid> --dry-run --no-content` — counts only, no file
   reads, no writes.
3. **Inspect the counts and scope.** Confirm the tenant id and letter count are what you expect.
4. **Controlled batches.** `npm run search:backfill:correspondence -- --tenant=<uuid> --batch=50 --max=200`. Repeat while
   moving the window; each run is idempotent (identity is the passage id, so a re-run overwrites rather than appends).
5. **Content pass** (optional, separate decision): drop `--no-content` on a cluster that can reach the object store; it
   reads files through `IStorageProvider` only, with the per-format byte ceiling.
6. **Reconcile.** `npm run search:reconcile:correspondence -- --tenant=<uuid>`. Exit `0` = reconciled, `2` = divergence
   (each finding labelled: `missing passages`, `missing body passage`, `missing attachment passage`, `missing archive
   passage`, `content passage gap`, `content indexed for ineligible file`, `stale or orphan passage`, `invalid passage
   identity`, `projection in another tenant`, `stale projection`), `1` = the check itself failed.
7. **Investigate every divergence** before repairing. A `stale or orphan passage` is the one that needs a human: it is a
   row whose authoritative owner is gone.
8. **Repeat only the necessary repair** (normally step 4 for the letters named by the findings).
9. **Record completion evidence** (counts before/after, finding labels, run ids). A green run on a disposable cluster is
   not evidence about production volume, cost, or provider quality.

Where the identity port is not reachable from the operator host, run the backfill from a host that has it: otherwise the
name tokens of re-projected letters are dropped (the CLI binds `UserDirectoryModule` precisely so this cannot happen
silently).

## 20. Final workspace status

| Area | Status |
| --- | --- |
| نامه‌های ارسالی | covered — number, subject, category, status, urgency, classification, people, body, attachments |
| صندوق دریافتی | covered — same fields, plus the sender's name for incoming mail |
| پیش‌نویس‌ها | covered — status label; trashed drafts withdrawn and rebuilt on restore |
| کارتابل ارجاعات | parent letter covered; referral note/level deliberately not indexed (§17.1) |
| بایگانی شخصی + پوشه‌ها | **implemented this phase** — folder name searchable for its owner only; rename/unarchive/delete followed |
| رهگیری | not applicable — no searchable identifier exists (§17.2) |
| طبقه‌بندی / فوریت | **implemented this phase** — display labels, default member silent |
| متن و پیوست‌ها | covered — unchanged since phases 2–6, re-verified end-to-end |
| امضا | deferred (§17.3) |

**COMPLETE.** Every actual workspace area has an evidence-based decision, the four real gaps are closed inside
`correspondence.letter`, authorization and tenant isolation are proven against a real cluster, and the index follows the
letter through every mutation this phase introduced.