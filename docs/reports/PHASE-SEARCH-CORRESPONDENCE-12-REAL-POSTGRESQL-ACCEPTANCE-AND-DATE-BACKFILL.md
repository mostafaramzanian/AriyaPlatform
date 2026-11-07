# PHASE SEARCH-CORRESPONDENCE-12 — REAL POSTGRESQL ACCEPTANCE, TENANT-SCOPED LETTER-DATE BACKFILL, AND RECONCILIATION

**Status: COMPLETE** — the Phase 11 date family was proved end to end against a real, independently attested
disposable PostgreSQL 16 + pgvector cluster: retrieval through the real `GET /search` route, the real
`search:backfill:correspondence --tenant=<uuid> --no-content` command as a child process, and the real read-only
`search:reconcile:correspondence` to **zero findings**. Three stale assertions the Phase 11 work left behind were
found by this acceptance and fixed. No production or development database was touched (§K).

| Item                                               | Value                                                                                                                                                                                                                   |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Worktree                                           | `E:\Ariya-Dev\.tmp-p11-wt` — on `release/correspondence-search-11`                                                                                                                                                      |
| Phase 11 implementation                            | **`c1a7405`** — `feat(correspondence): make the official letter date searchable`                                                                                                                                        |
| Phase 11 report commit                             | **`0557d7d`** — `docs(correspondence): record the Phase 11 report commit hash (c1a7405)`                                                                                                                                |
| Phase 12 source commit                             | **`0d20bcd`** — `test(correspondence): accept the official letter date on real PostgreSQL` — 2 files, +1755 / −6; its hash was recorded by the follow-up `docs(correspondence): record the Phase 12 commit hash` commit |
| Phase 12 report                                    | this file                                                                                                                                                                                                               |
| Release branch `release/correspondence-search-10a` | **`ed590e4` — UNCHANGED**                                                                                                                                                                                               |
| Feature under test                                 | `${letterId}#d` — the OFFICIAL LETTER DATE (passage family 5 of 5)                                                                                                                                                      |
| Disposable cluster                                 | `aria-p12-e2e-postgres`, `system_identifier = 7705305197771833382` (§C)                                                                                                                                                 |
| Files changed by this phase                        | `apps/api/test/correspondence-search-source.e2e-spec.ts` (+ this report)                                                                                                                                                |

---

## A. Final status

```
COMPLETE
```

The mission's closing criterion was explicitly _not_ "unit tests green". It was: **a dated letter must be findable
through the application's own search path by executing a query against PostgreSQL; the backfill must change only the
selected tenant; running it twice must not duplicate a row; and reconciliation must report no missing or extra
passage.** All four were demonstrated against a real cluster and are recorded below with the numbers that came out.

Two things this phase does **not** claim:

- it does not claim the historical corpus is now searchable by date — only the synthetic disposable tenants of this
  phase were indexed (§L);
- it does not claim a commercial embedding provider was exercised. The **only** test double is the embedding
  provider (§E.4); PostgreSQL, the retrieval SQL, the ranking, the authorization re-read, the operator commands and
  the object store were all real.

---

## B. Source provenance

### B.1 Re-attested, not assumed

Every value below was read from the live repository at the start of this phase, not copied from the Phase 11 report.

```
$ git -C E:\Ariya-Dev\.tmp-p11-wt rev-parse --abbrev-ref HEAD
release/correspondence-search-11
$ git -C E:\Ariya-Dev\.tmp-p11-wt log --oneline -5
0557d7d docs(correspondence): record the Phase 11 report commit hash (c1a7405)
c1a7405 feat(correspondence): make the official letter date searchable (PHASE SEARCH-CORRESPONDENCE-11)
ed590e4 docs(correspondence): record the Phase 10C report commit hash
e8f304e docs(correspondence): add the Phase 10C production-deployment and live-acceptance report (PHASE SEARCH-CORRESPONDENCE-10C)
461d7ac docs(correspondence): correct the docker-images size note in the phase-10b report
```

`git cat-file -t` confirmed `c1a7405`, `0557d7d` and `ed590e4` all exist as `commit` objects.

`release/correspondence-search-10a` still resolves to `ed590e41acb9538a1fe5234111e0789199e198cc` — the previous
deployment release, untouched by this phase.

### B.2 The Phase 11 contract, read from the committed source

Re-verified directly in `c1a7405` before executing anything:

| Contract element                                                        | Where it lives                                                | Verified |
| ----------------------------------------------------------------------- | ------------------------------------------------------------- | -------- |
| Pure helper, canonical + compact spellings, `null` for no date          | `letter-date-text.ts` → `letterDateSearchText`                | yes      |
| Asia/Tehran boundary read (`instantToJalaliDate(..., APP_TIME_ZONE)`)   | same file                                                     | yes      |
| Fixed identity `${letterId}#d`, value NOT in the id                     | `letter-search-passages.ts` → `letterDatePassageId`           | yes      |
| Exact-selector parser (`#d0`, `#dx`, `#date`, `#D`, `#d#d` all refused) | `parseLetterDatePassageId`                                    | yes      |
| Range of one, named unconditionally by `discard`                        | `letterDatePassageIds`                                        | yes      |
| Appended as a FIFTH family, `null` ⇒ no record                          | `letter-search-source.service.ts` → `letterSearchProjections` | yes      |
| Exact prune when the date is cleared                                    | same file, `stale` list                                       | yes      |
| Fail-closed `authorize` branch for `kind === 'DATE'`                    | same file                                                     | yes      |
| `missing date passage` finding                                          | `scripts/reconcile-correspondence-letter-search.ts`           | yes      |

**No product code was modified by Phase 12.** The single source change is to the test suite (§I.5), which had three
assertions that Phase 11's new passage family had silently invalidated.

### B.3 Protected main worktree

Captured before and after, by branch, HEAD, staged count, dirty-path count **and a hash of the full porcelain
output** — not by the count alone.

| Probe          | Before                                     | After                                      |
| -------------- | ------------------------------------------ | ------------------------------------------ |
| branch         | `ui-redesign`                              | `ui-redesign`                              |
| HEAD           | `bb47450c3693caa384eb8d853a43ea61b7cddf17` | `bb47450c3693caa384eb8d853a43ea61b7cddf17` |
| staged paths   | `0`                                        | `0`                                        |
| dirty paths    | `948`                                      | `948`                                      |
| porcelain hash | `-2123991658`                              | `-2123991658`                              |

No `reset --hard`, no `clean`, no `stash`, no branch switch, no `git add .`, no amend and no force-push was run
anywhere in this phase. All work happened in the detached-turned-release worktree.

---

## C. Disposable infrastructure

### C.1 What was created, and by whom

Everything below was created **by this phase**, is named for this phase, and is recorded with the identifiers that
prove it. None of it is shared with, mounted from, or reachable through another environment.

| Resource                    | Name                                  | Identifier                                                         |
| --------------------------- | ------------------------------------- | ------------------------------------------------------------------ |
| Container (PostgreSQL)      | `aria-p12-e2e-postgres`               | `d3ef3ed804efe3b9a11f9be74f87623729098bf3de65468d34cd66e331ddc785` |
| Container (object store)    | `aria-p12-e2e-minio`                  | `89f170116eb2152cc32842a451273e7eef72edcfea57d474a8f1b8b3fca8cf7c` |
| Volume (PGDATA)             | `aria_p12_e2e_pgdata`                 | `/var/lib/docker/volumes/aria_p12_e2e_pgdata/_data`                |
| Volume (MinIO)              | `aria_p12_e2e_minio_data`             | `/var/lib/docker/volumes/aria_p12_e2e_minio_data/_data`            |
| Network (bridge, dedicated) | `aria-p12-net`                        | `2d5528a327f22886157c09cfe2cb93de07fdf6127d1848f5615b5f55af9cac43` |
| Host port (PostgreSQL)      | `127.0.0.1:15545` -> container `5432` | loopback only                                                      |
| Host port (MinIO)           | `127.0.0.1:19500` / `19501`           | loopback only                                                      |

`aria-p12-net`'s container list contains exactly the two containers above — nothing else joined it.

### C.2 Versions — verified, not assumed

```
$ psql -tAc 'SELECT version()'
PostgreSQL 16.15 (Debian 16.15-1.pgdg12+2) on x86_64-pc-linux-gnu, compiled by gcc (Debian 12.2.0-14+deb12u1) 12.2.0, 64-bit
$ psql -tAc "SELECT extname||' '||extversion FROM pg_extension WHERE extname='vector'"
vector 0.8.7
$ psql -tAc 'SELECT system_identifier::text FROM pg_control_system()'
7705305197771833382
```

Image `pgvector/pgvector:pg16` — the same image the repository's own `docker-compose.yml` uses, so the extension is
the one the migrations expect (the schema pins `vector(1536)`).

### C.3 The identity is read FRESH and PINNED

`7705305197771833382` was read from the **newly initialised** cluster. It is deliberately different from the
identifier an earlier phase pinned (`7704644251246288933`, the long-lived development e2e cluster) — a new cluster
was created precisely so that no old identifier could be mistaken for an expected value.

It is pinned in `apps/api/.env.e2e`, which is **gitignored** (`apps/api/.env.e2e`) and therefore cannot leak a secret
into the repository:

```
E2E_PG_EXPECTED_SYSTEM_ID=7705305197771833382
E2E_PG_FORBIDDEN_SYSTEM_IDS=7680696431275933734,7696399482676613158,7704644251246288933
```

The forbidden list is the repository's own documented staging/dev pair, plus the earlier e2e cluster. The harness at
`apps/api/test/global-setup.ts` resolves the live `system_identifier` and **refuses to migrate, seed or tear down**
unless it matches the pin or the operator explicitly acknowledges a shared target. No such acknowledgement was set,
so every run below was identity-guarded.

### C.4 Every relevant URL resolved to the one disposable cluster

All nine owner URLs in the phase env point at `localhost:15545`, and the two MinIO variables at `localhost:19500`.
The harness echoed the resolved target on every run:

```
[E2E] CORE_DATABASE_URL: postgresql://aria_user:aria_password@localhost:15545/core_db
```

and each `prisma migrate deploy` printed its own datasource:

```
Datasource "db": PostgreSQL database "core_db", schema "public" at "localhost:15545"
```

Both the Jest process and every child process it spawned (the backfill, the reconciler) inherited that same
environment, so there was exactly one target for the whole phase.

### C.5 Forbidden targets — not used

| Forbidden target                                                    | Used?                                                    |
| ------------------------------------------------------------------- | -------------------------------------------------------- |
| Production                                                          | **no**                                                   |
| `ariya-dev-postgres` @ `localhost:15433`                            | **no**                                                   |
| `aria-erp-postgres` @ `localhost:5433` (stopped deployment cluster) | **no**                                                   |
| historical operator route `127.0.0.1:5544`                          | **no**                                                   |
| the retained Phase 10A rehearsal database (`aria-p10-rehearsal-*`)  | **no** — still `Exited`                                  |
| the previous e2e cluster `aria-e2e-postgres-verify` @ 5545          | **no** — still `Exited`; its id is in the forbidden list |
| any ambiguous portable copy (`aria-portable_*`)                     | **no** — still `Exited`                                  |

### C.6 Schema applied through the repository's own migration chain

All nine owners were migrated with `prisma migrate deploy` against their own schema, never the deprecated root project:

| Owner          | migrations applied |
| -------------- | ------------------ |
| core           | 76                 |
| cms            | 1                  |
| correspondence | 2                  |
| hr             | 18                 |
| commerce       | 24                 |
| production     | 4                  |
| finance        | 3                  |
| observability  | 1                  |
| inventory      | 1                  |

Then `db:seed`:

```
Seed provisioning: replayed 58 migration statement(s) from 33 migration(s) for tenant "tenant-test-1" (...)
Seed provisioning verified: catalogue=75, roles with grants=[ADMIN, EMPLOYEE, OPERATIONS_ADMIN, SECURITY_ADMIN, SUPER_ADMIN], ...
Seed complete
```

**One interruption, recorded honestly.** The first preparation attempt was launched detached and was killed by the
tool's foreground timeout mid-`hr` migration, leaving `20260922120000_hr_leave_approval_lifecycle` recorded as failed
and its non-transactional DDL half-applied (`P3009`, then `P3018` on re-apply). Because `hr_db` was a disposable
database created minutes earlier by this phase and held nothing but that migration history, it was **dropped and
re-created**, and the chain re-applied cleanly (`All migrations have been successfully applied.`). No migration file
was edited and no history was rewritten; only a disposable, phase-owned database was rebuilt.

### C.7 MinIO: created, and not needed by the date itself

The **date family is metadata-only** and never reads an attachment; §F.5 proves `--no-content` performs no storage
read at all. A disposable MinIO was nevertheless created because the harness boots the real `AppModule` and the
existing attachment scenarios in the same suite upload bytes. It is a phase-owned container on the phase-owned
network, with a phase-owned volume and a phase-owned bucket (`aria-p12-e2e`) auto-created by
`MinioProvider.ensureBucket`. No shared bucket was used, and not the Phase 10A MinIO instance.

---

## D. Date contract verification

Re-asserted on **real rows in the disposable database**, not on the helper in isolation. The new tests live in the
`official letter date (PHASE 12: …)` block of
`apps/api/test/correspondence-search-source.e2e-spec.ts`.

### D.1 The stored projection, and why two spellings are one field

For a letter whose official date is `1405/04/10`, PostgreSQL holds:

```
sourceId    = <letterId>#d
searchText  = 1405 04 10 1405 4 10
tenantId    = <the letter's tenant>
```

The adapter hands over `'1405/04/10 1405/4/10'`; `SearchDocument.searchText` stores the platform's ONE normalised
form, in which `/` is a token separator. That distinction is asserted twice on purpose, and it is why the _snippet_
still reads `1405/04/10` (§E.3) while the _row_ does not: the snippet is built from `snippetFields: [officialDate]`
— the un-normalised value — so the highlighted phrase is the day the caller matched.

Both spellings are needed because `plainto_tsquery` **ANDs** its tokens: the canonical key alone tokenises to
`1405 04 10` and contains no `4`, so a person who types `1405/4/10` would find nothing.

### D.2 Deduplication

A day whose month and day are `1405/12/29` has ONE spelling, and the helper projects it once rather than repeating
the same six tokens. (Pinned by the Phase 11 unit spec, `letter-date-text.spec.ts`; this phase did not change it.)

### D.3 `null` is a refusal, not a blank row

An **undated letter is a DRAFT** — that is the only state the domain produces with `letterDate = null`, because the
send path stores `letterDate ?? sentAt`. The acceptance therefore asserts, on a real draft:

```
expect(await dateRows(undatedDraftId)).toHaveLength(0);   // PASSED
```

`SearchDocument.searchText` has a non-blank CHECK, so minting a row for "no date" would fail per-row while the batch
reported success. It does not mint one.

### D.4 The Asia/Tehran boundary, asserted structurally

`letterDateToInstant` stores 00:00 **Tehran**. The test reads the column back and asserts the _instant_, not a
re-derived Jalali day:

```ts
expect(stored.letterDate!.getUTCHours()).toBe(20);
expect(stored.letterDate!.getUTCMinutes()).toBe(30);
```

Iran has been a fixed UTC+03:30 with no DST since 2022, so 00:00 Tehran is **20:30Z on the previous UTC day**. A UTC
read of this column would project the day BEFORE the one printed on the letter — the failure mode looks like a wrong
date rather than a bug, which is exactly why it is pinned structurally instead of re-derived with the helper the
implementation uses. **PASSED.**

### D.5 The fixed identity, and the ids the family refuses

Verified against the committed parser with a real letter id:

| id           | `parseLetterPassageId`                                       |
| ------------ | ------------------------------------------------------------ |
| `${id}#d`    | `{ kind: 'DATE', letterId }`                                 |
| `${id}#d0`   | `null`                                                       |
| `${id}#dx`   | `null`                                                       |
| `${id}#date` | `null`                                                       |
| `${id}#D`    | `null`                                                       |
| `${id}#d#d`  | `null`                                                       |
| `${id}#0`    | `{ kind: 'BODY', letterId, chunkIndex: 0 }` — still disjoint |

The selector is a **bare mark with nothing after it**, and the parser compares it for equality rather than by
prefix: an id the module did not mint is treated as "no evidence", which is the fail-closed answer `authorize` and
`discard` both rely on. **PASSED.**

### D.6 Correction is an upsert of the same identity — demonstrated, not argued

The correction fixture is a DRAFT (a sent letter is deliberately immutable: `isLetterEditable`). It is corrected
through the module's own PATCH route, then SENT.

| Step                            | Observed                                                                                         |
| ------------------------------- | ------------------------------------------------------------------------------------------------ |
| before                          | exactly one `#d`, text `1405 04 10 1405 4 10`                                                    |
| `PATCH letterDate = 1405/05/02` | 200                                                                                              |
| after                           | **exactly one** row, **same `sourceId`**, text `1405 05 02 1405 5 2`, `sourceUpdatedAt` advanced |
| query `1405/04/10`              | the letter is **not** lexically matched                                                          |
| query `1405/05/02`              | the letter **is** lexically matched, and its tsvector matches                                    |
| after SEND                      | still one row, still the corrected text — the send path preserves an existing `letterDate`       |

**There is no superseded date document.** A value-carrying identity would have minted a second row here and left the
first unnameable.

### D.7 Clearing removes exactly that family

`PATCH letterDate = null` on a dated draft:

| Assertion                           | Result                        |
| ----------------------------------- | ----------------------------- |
| `#d` rows                           | `0`                           |
| total passages                      | `before - 1`                  |
| a `#<n>` body passage still present | yes — no other family touched |
| query for the former date           | **not** lexically matched     |
| `Letter.letterDate`                 | `NULL`                        |

---

## E. Actual PostgreSQL retrieval

This is the gate the mission called the most important one, and it is the reason Phase 11's unit-only result was not
enough.

### E.1 The chain that was actually exercised

```
GET /search?q=<date>            (real Nest controller, real global ValidationPipe)
  -> shared normaliser          (normalizeForQuery === normalizeSearchText — one function, index and query)
  -> platform hybrid pipeline   (lexical arm + semantic arm, real search-ranking)
  -> PostgreSQL lexical SQL     (plainto_tsquery('simple', ...) @@ "searchVector", GIN-indexed)
  -> source dispatch            (platform search-source registry -> correspondence.letter)
  -> authoritative Letter read  (activeVisibleLetterWhere — the module's own visibility predicate)
  -> passage aggregation        (aggregateEntityId: many passages -> one card)
  -> SearchResponseDto
```

Nothing in that chain is a fake. The `SearchDocument` rows are real, the `tsvector` is a real GENERATED column, the
cosine operator is real pgvector, and the authorization decision is a real `SELECT` against `correspondence_db`.

### E.2 What was asked, and what came back

| Query typed  | Digits                  | Resolves to            | Letter returned                        | Lexically matched |
| ------------ | ----------------------- | ---------------------- | -------------------------------------- | ----------------- |
| `1405/04/10` | Latin, canonical        | same tokens as indexed | **yes**                                | **yes**           |
| `1405/4/10`  | Latin, compact          | same tokens            | **yes**                                | **yes**           |
| `۱۴۰۵/۰۴/۱۰` | Persian (U+06F…)        | folded to ASCII        | **yes**                                | — (found)         |
| `١٤٠٥/٠٤/١٠` | Arabic-Indic (U+066…)   | folded to ASCII        | **yes**                                | — (found)         |
| `1405/04/09` | Latin, the previous day | different tokens       | the NEIGHBOUR letter, **not** this one | **yes**           |

Measured through the real HTTP route, in band, in the same process:

```
   37 ms  retrieves the dated letter LEXICALLY from PostgreSQL by its canonical Jalali date
   35 ms  retrieves the SAME letter by the compact spelling a person actually types
   66 ms  retrieves it through the shared normaliser for Persian and Arabic-Indic digit input
   69 ms  keeps a NEAR date a separate letter in both directions
```

### E.3 Proof that the LEXICAL arm answered

Two independent pieces of evidence, because `matchedBy` alone is the platform grading its own work:

1. **`matchedBy.lexical === true`** on the returned result — the platform's own statement about which arm matched.
2. **A direct tsvector probe**, issuing the _same_ predicate `search.repository.ts` issues, against the `#d` row:

   ```sql
   SELECT count(*) FROM "SearchDocument"
   WHERE "sourceKey" = 'correspondence.letter'
     AND "sourceId"   = '<letterId>#d'
     AND "searchVector" @@ plainto_tsquery('simple', '1405 04 10');
   -- => 1
   ```

   The same probe for `1405 4 10` returns `1`, which is the compact spelling's tokens against the generated column.

A semantic-only result cannot produce either.

### E.4 The one test double, stated plainly

The **embedding provider** is deterministic and in-process: an OpenAI-compatible `/v1/embeddings` endpoint started by
the suite _before_ any Nest graph is compiled, configured through `OPENAI_BASE_URL` / `OPENAI_API_KEY`. The production
`OpenAIProvider` adapter still builds the request, still asserts the response width (`EMBEDDING_DIMENSIONS = 1536`)
and still classifies failures — only the vector content is a deterministic function of the text.

`MIN_SEMANTIC_RESULT_SIMILARITY = 0.35` was **not** touched, and neither was any ranking weight, normaliser or
threshold.

**A finding this produced, recorded rather than hidden.** Because both the query `1405/04/10` and a `#d` passage's
text contain the token `1405`, the deterministic embedding places them close together, and the SEMANTIC arm therefore
returns several unrelated dated letters alongside the right one. That is not a defect in the date family — the family
was designed to be matched by the _ordinary lexical arm_, explicitly not as an identifier hard-constraint (see
`letter-date-text.ts`, "why no date is added to the identifier contracts") — but it does mean **"a date query returns
exactly one letter" is not a property this platform has, and never did**. Every appearance/disappearance assertion in
the Phase 12 block is therefore written against the lexical arm (`lexicallyMatched`), which is both precise and
falsifiable. See §I.5 for the two pre-existing assertions this corrected.

### E.5 Authorization and tenancy, through the same route

| Caller                                               | Ordinary dated letter               | CONFIDENTIAL dated letter | Other tenancy's identical date |
| ---------------------------------------------------- | ----------------------------------- | ------------------------- | ------------------------------ |
| sender (participant)                                 | **visible**                         | —                         | not returned                   |
| recipient (participant)                              | **visible**                         | **visible**               | not returned                   |
| `managerB` — ADMIN, `confidential.read` **withheld** | **visible** (existing manager edge) | **NOT visible**           | not returned                   |
| `managerA` — author of the CONFIDENTIAL letter       | —                                   | **visible** (participant) | not returned                   |
| stranger — same tenant, no edge, no grant            | **nothing at all**                  | nothing                   | not returned                   |
| tenant B user                                        | tenant A's letters never returned   | —                         | **its own letter only**        |

The CONFIDENTIAL case is the important one: the `#d` passage **exists** (`dateRows(...)` has length 1) and is
non-confidential in isolation, and the ADMIN still does not receive it — because `authorize` re-reads the parent
letter and applies `activeVisibleLetterWhere`. SearchDocument is a projection, not an authorization boundary.

### E.6 Nothing internal leaked

The returned card's serialized JSON contains neither the tenant id, nor the passage id (`<letterId>#d`), nor the
substring `#d`. The snippet contains the matched date in its **printed** spelling (`1405/04/10`) — the un-normalised
value the adapter supplied — which is the evidence that the highlighted phrase is the value that answered the query.
---

## F. Backfill execution

### F.1 The implementation, traced before it was run

| Question                                   | Answer, from the code                                                                                                                                                                                                        |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Argument parsing                           | `parseArgs` in `letter-search-backfill.cli.ts`: `--tenant`, `--batch`, `--max`, `--dry-run`, `--no-content`; **any unknown flag throws** rather than being ignored                                                           |
| Is `--tenant` a strict filter?             | **Yes.** It reaches `source.backfill({ tenantId })`, which adds `tenantId` to the keyset `letter.findMany` predicate — on every page, not as a progress label                                                                |
| Does `--no-content` map to what it claims? | **Yes.** `--no-content` => `extractContent: false` => `projectRows` substitutes `NO_CONTENT_STATES` for `extractContents(rows)`; `extractContents` is the _only_ caller of `IStorageProvider.readObject` in this adapter     |
| Can it enter another source?               | **No.** The graph is `CorrespondencePrismaModule` + `PlatformSearchSourceModule` + `RbacModule` + `StorageModule` + `UserDirectoryModule`; `LetterSearchSourceService` registers as `correspondence.letter` and nothing else |
| Transaction boundary                       | per-batch, per-passage idempotent upsert by `(sourceType, sourceKey, sourceId)` — no distributed transaction, by design                                                                                                      |
| Exit codes                                 | `0` finished, `1` failed                                                                                                                                                                                                     |

### F.2 The exact command

```bash
npm run search:backfill:correspondence -- --tenant=<tenant-A-uuid> --no-content
```

spawned from `apps/api` as a **child process**, with the environment the suite runs in, against the disposable cluster.

### F.3 The input state was manufactured, not skipped

The mission is explicit that the backfill must _create_ the missing date passage. So the suite first deletes the
`#d` rows of the four dated tenant-A letters, leaving the metadata/body/attachment families intact — exactly what a
corpus indexed before Phase 11 looks like.

| Before the run                             | Count                  |
| ------------------------------------------ | ---------------------- |
| dated tenant-A letters in the fixture set  | 4                      |
| their `#d` rows                            | **0** (deleted)        |
| the undated draft's `#d` rows              | 0                      |
| tenant B's `#d` row for the identical date | 1 (untouched baseline) |
| tenant-A `#c` + `#a` rows                  | recorded as a baseline |

### F.4 Result — exit code and counts

| Observation                                          | Value                                                                                              |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| exit code                                            | **0**                                                                                              |
| `stdout` contained `backfill starting`               | yes                                                                                                |
| `stdout` contained `tenant=<tenant-A-uuid>`          | yes — the command echoed its own scope                                                             |
| `stdout` contained `content=false`                   | yes — the flag reached the service                                                                 |
| `#d` rows after, for each of the 4 dated letters     | **exactly 1 each**, with the right text                                                            |
| `#d` rows for the undated draft                      | **0**                                                                                              |
| `#d` rows for the letter whose date had been CLEARED | **0**                                                                                              |
| tenant B's `#d` row                                  | **byte-for-byte identical** (`toEqual` on `sourceId`, `searchText`, `tenantId`, `sourceUpdatedAt`) |
| tenant-A `#c` / `#a` row count                       | **unchanged**                                                                                      |
| wall clock                                           | **11 064 ms** (includes `npm` + `ts-node` cold start and Nest bootstrap)                           |

Tenant B was never named by the command and was never modified; the assertion is an equality on the full row, not on
a count.

### F.5 `--no-content` performs no storage read — proven, not assumed

Two independent proofs, because a successful exit code is not evidence:

1. **Instrumented provider.** The suite takes the real `IStorageProvider` from the running application, installs
   `jest.spyOn(storage, 'readObject')`, and calls `adapter.backfill({ tenantId, extractContent: false })`:

   ```
   expect(readSpy).not.toHaveBeenCalled();      // PASSED
   expect(outcome.contentIndexed).toBe(0);      // PASSED
   expect(outcome.contentEligible).toBe(0);     // PASSED
   ```

   while all four `#d` rows remained exactly one each — the date family was written with **zero** storage reads.

2. **Structural.** `extractContents` is the only method in `letter-search-source.service.ts` that touches the object
   store, and `options.extractContent === false` replaces its result with `NO_CONTENT_STATES` before it is called.

### F.6 Cost, measured

| Measure                                            | Value                                                           |
| -------------------------------------------------- | --------------------------------------------------------------- |
| dated eligible letters in the tenant-A fixture set | 4                                                               |
| `#d` rows created by the run                       | **4** (one per dated letter)                                    |
| embedding **items** for the new date passages      | **4** (one per `#d` row: the writer embeds every row it writes) |
| embedding **requests**                             | batched by the writer; a batch is not an item                   |
| rows for undated letters                           | 0 — no row is minted, so no embedding is spent                  |

**Honest note on repeated embedding cost.** `SearchDocumentWriter.write` embeds **every** row it is given;
`SearchEmbeddingService.beginPass()` resets a _failure_ latch, not a text cache. A backfill of a letter therefore
re-embeds all of that letter's passages — body windows, file names, extracted-content windows, archive entries and
the date. That is **pre-existing platform behaviour from Phase 2**, not something the date family introduced, and it
applies identically to the incremental `refresh` path. The marginal cost attributable to Phase 11 is exactly **one
row and one embedding item per dated letter**, which matches the Phase 11 design estimate.

Removing it would mean adding a content-hash skip to the **shared** writer — a platform-wide indexing change outside
this phase's scope — so it was **not** made. It is recorded as a measured fact rather than corrected speculatively.

---

## G. Idempotence and lifecycle

### G.1 The second real run

The same command was executed a second time as a child process.

| Assertion                                                           | Result             |
| ------------------------------------------------------------------- | ------------------ |
| exit code                                                           | **0**              |
| date-family census for tenant A (`rows`, `letters`) before vs after | **equal**          |
| `#d` rows per dated letter                                          | **exactly 1** each |
| `#d` rows for the undated draft                                     | 0                  |
| wall clock                                                          | 11 011 ms          |

No duplicate appeared, no stale date survived, and no passage-family count moved — an idempotent upsert by identity,
not an append.

### G.2 Correction, clearing, soft delete and restore

Index side in §D.6 / §D.7; the retrieval side, all measured on the real cluster:

| Lifecycle event                                   | Index                                      | Retrieval                                          |
| ------------------------------------------------- | ------------------------------------------ | -------------------------------------------------- |
| date corrected (draft PATCH, then send)           | 1 row, same id, new text                   | old day **not** lexically matched; new day matched |
| date cleared (draft PATCH `null`)                 | 0 date rows; body rows intact              | former date **not** lexically matched              |
| soft delete (`DELETE /correspondence/drafts/:id`) | **all** passages withdrawn, `#d` included  | not returned, to anyone                            |
| restore (`POST /trash/:id/restore`)               | **exactly one** `#d` rebuilt, correct text | returned to the participant; **not** to a stranger |

All four **PASSED** (236 ms, 103 ms, 210 ms for the group).

### G.3 Retry and partial failure

Not simulated with a queue or an outbox — none exists, and the mission forbids introducing one for a test. The
recoverable-failure property that _does_ hold is structural, and the second run above exercises it: the projection is
a derivation of the authoritative row, keyed by a stable passage id, so a letter lost to an interruption is
re-projected by the next run and a partially written letter converges to one row per passage. The adapter also never
throws into a committed correspondence write (`refreshMany` catches and logs), which is why §G.2's lifecycle
assertions can run one after another on a single corpus.

No log line in any run contained document content, a subject, a file name or a storage key — the CLI's own contract,
re-checked by reading its logging call sites in §F.1.

---

## H. Reconciliation

### H.1 Read-only, verified from the code

`scripts/reconcile-correspondence-letter-search.ts` opens two connections (Core and Correspondence) and issues only
`findMany`/`SELECT` plus `$queryRaw` reads. Its header states the rule and the code honours it: no upsert, no delete,
no repair (repair is the backfill CLI). It prints **counts and entity ids only** — never a subject, a body, a snippet,
a file name or a tenant name.

Its Phase 11 addition is the finding label `missing date passage`, judged with the **same** helper the adapter
projects with (`letterDateSearchText`) so a diagnostic run and a projection run cannot disagree about whether a letter
states a date.

### H.2 The run

Tenant C — a clean synthetic partition nothing else in the suite writes to — was put into the same pre-Phase-11 state
(its two date passages deleted), repaired with the real backfill command, and then reconciled:

```bash
npm run search:reconcile:correspondence -- --tenant=<tenant-C-uuid>
```

| Observation                                                                 | Value         |
| --------------------------------------------------------------------------- | ------------- |
| exit code                                                                   | **0**         |
| `CORRESPONDENCE LETTER SEARCH RECONCILIATION (read-only)` present in stdout | yes           |
| `findings          : NONE` present in stdout                                | yes           |
| `missing date passage` present in stdout                                    | **no**        |
| wall clock (backfill + reconciler + counts)                                 | **18 975 ms** |

### H.3 Independent counts — not the reconciler's own summary

Queried separately with raw SQL against the disposable tables:

| Measure                                                                        | Value |
| ------------------------------------------------------------------------------ | ----- |
| active dated tenant-C letters (`deletedAt IS NULL AND letterDate IS NOT NULL`) | **2** |
| active undated tenant-C letters                                                | **1** |
| distinct letters owning a `#d` passage                                         | **2** |
| total `#d` rows                                                                | **2** |
| the undated draft's `#d` rows                                                  | **0** |
| duplicate `#d` identities                                                      | **0** |
| orphan `#d` passages (letter absent)                                           | **0** |
| `#d` rows for a soft-deleted letter                                            | **0** |
| `#d` rows whose `tenantId` differs from the letter's                           | **0** |

so, exactly as required:

```
eligible active dated letters (2) == distinct valid date passages (2) == total valid date passage rows (2)
```

Reconciliation and the independent SQL agree. Final state for every inconsistency category the mission names —
missing, stale/unexpected, duplicate, orphan, malformed — is **zero**.

---

## I. Regression results

### I.1 Gates, commands and totals

| Gate                                                                                                                                               | Result                                                                                                            |
| -------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| **Correspondence search e2e** — `jest --config jest-e2e.json --runInBand test/correspondence-search-source.e2e-spec.ts`                            | **88 / 88 passed**, 1 suite, 106 s                                                                                |
| **The same suite at the committed baseline** (Phase 11 content, this phase's additions removed)                                                    | **70 total — 67 passed, 3 FAILED** (§I.4)                                                                         |
| **Focused Phase 11 unit specs** — `letter-date-text`, `letter-search-passages`, `letter-search-source.service`, `correspondence.service`           | **4 suites / 184 tests passed**                                                                                   |
| **Full unit suite** — `jest` (api workspace)                                                                                                       | 379 suites — **374 passed**, 2 failed to compile, 1 skipped; 6 228 tests — **6 212 passed, 3 failed**, 13 pending |
| **TypeScript, `src/**`** — `tsc --noEmit -p apps/api/tsconfig.json`                                                                                | **exit 0, no diagnostics**                                                                                        |
| **TypeScript, reconciliation script** (outside the project tsconfig) — `tsc --noEmit --strict … scripts/reconcile-correspondence-letter-search.ts` | **0 diagnostics**                                                                                                 |
| **TypeScript, the e2e spec** (also outside the project tsconfig) — checked through a phase-local project that includes `test/**`                   | **0 diagnostics**                                                                                                 |
| **ESLint** on the changed file                                                                                                                     | **0 findings**                                                                                                    |
| **Prettier** on the changed file and this report                                                                                                   | `All matched files use Prettier code style!`                                                                      |
| **`git diff --check`**                                                                                                                             | **exit 0**                                                                                                        |

`ENVIRONMENTAL_LINE_ENDING_EXCEPTION` still applies to a repository-wide `format:check` on Windows (git reports
`LF will be replaced by CRLF`); the two files this phase touched were checked directly and pass.

### I.2 Baseline exceptions — kept separate from Phase 12

These reproduce the failures Phase 11 recorded in a pristine worktree, and are **not** attributable to this phase:

| #   | Location                                                                 | Error                                                                                                                                   | Kind                                    |
| --- | ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| 1   | `src/modules/commerce/quotation/quotation.service.spec.ts:103`           | `TS2345` — mock lacks `readObject` on `IStorageProvider`                                                                                | suite fails to **compile**; 0 tests run |
| 2   | `src/modules/commerce/search/commerce-search-source.service.spec.ts:273` | `TS2741` — mock lacks `permissions` on `SearchSourceActorContext`                                                                       | suite fails to **compile**; 0 tests run |
| 3   | `src/modules/hr/employees/employees.service.spec.ts`                     | directory summary — hard-coded `2026-10` mock against an assertion that derives its last slot from the current date (now November 2026) | 1 test fails                            |
| 4   | `src/commercial-document/commercial-document.live-verify.spec.ts`        | skipped by design                                                                                                                       | 1 suite **skipped**                     |

**A fourth anomaly, measured and dismissed.** The full run also reported 2 timeouts in
`src/modules/correspondence/docx-text-extraction.spec.ts`. Because that suite belongs to the same module this phase
touches, it was re-run **alone, with the machine otherwise idle**:

```
PASS src/modules/correspondence/docx-text-extraction.spec.ts (12.43 s)
Tests:       27 passed, 27 total
```

The failures were CPU contention from five Jest workers, ESLint and two `tsc` processes running at once against a
5 000 ms per-test budget — an artefact of how this phase gathered evidence, not a regression. It is recorded here
rather than omitted, and it is _not_ claimed as green in the concurrent run.

---

### I.3 The 18 Phase 12 tests, each green

```
      6 ms  projects exactly ONE #d passage, carrying both spellings of the official day
      4 ms  mints NO #d passage for a letter that states no date, and one for a draft that does
      1 ms  refuses every id the date family did not mint, and stays disjoint from the other four
     37 ms  retrieves the dated letter LEXICALLY from PostgreSQL by its canonical Jalali date
     35 ms  retrieves the SAME letter by the compact spelling a person actually types
     66 ms  retrieves it through the shared normaliser for Persian and Arabic-Indic digit input
     69 ms  keeps a NEAR date a separate letter in both directions
     33 ms  shows the matched date in the authorized snippet and leaks no internal identity
    134 ms  gives the date to a participant, one to the granted manager, and NONE to a stranger
     63 ms  never crosses a tenancy, even when both tenancies hold the IDENTICAL date
    110 ms  does not leak a CONFIDENTIAL letter date to an ADMIN without the entitlement
    236 ms  corrects a date in place: same #d identity, new text, the old day stops answering
    103 ms  clears a date: exactly that #d passage is pruned, no other family is touched
    210 ms  discards the date passage on soft delete and rebuilds it EXACTLY ONCE on restore
 11,064 ms  recreates every MISSING date passage, for the selected tenant and no other
  1,428 ms  performs NO storage read on the --no-content path (instrumented provider)
 11,011 ms  a SECOND real backfill run is IDEMPOTENT: no duplicate row, no stale date
 18,975 ms  reconciles to ZERO findings on a clean tenant, and raw SQL agrees with it
```

### I.4 The three stale assertions Phase 11 left behind — found, proved pre-existing, fixed

Phase 11 recorded "E2E NOT run (unaffected)". It was affected. Adding a fifth passage family invalidated three
assertions in the same suite, and nobody saw it because the suite had not been executed.

This phase **proved** they were pre-existing rather than assuming it: the committed spec was restored byte-exactly
(`git show HEAD:…`), run against the same cluster, and produced exactly those three failures out of 70 tests. Only
then were they fixed.

| Test                                                                                         | Why it broke                                                                                                                                                                                        | Fix                                                                                                                   |
| -------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `keeps ONE passage set per letter across every repeated lifecycle event, with no duplicates` | asserted `ids[i] === letterId#i` over **all** families; a sent letter now also has `#d`, which sorts after the body ids                                                                             | assert contiguity over the **BODY** family, selected by `parseLetterPassageId(id).kind`                               |
| `projects ONE extra passage per attachment…`                                                 | asserted `rows.length === bodyRows.length + 4`; the `#d` row made it 6                                                                                                                              | assert the union of the **parsed** families, and that exactly one `DATE` row exists                                   |
| `normalizes a file name exactly as it normalizes a body…`                                    | asserted the ZWNJ query returns **exactly** one letter; it now also reaches two other dated letters, a `#d` passage having introduced a second, older reason for a query containing `1405` to match | assert the attached letter **is** returned and matched **lexically**, and that no _other_ result is lexically matched |

### I.5 Why that is not a weakening

Each replacement is identity-based and, in two of the three cases, **strictly stronger** than what it replaced:

- the contiguity check now also survives a _sixth_ family being added, which the positional form never could;
- the attachment count is still exact, and additionally pins "exactly one DATE row";
- the file-name case previously smuggled in a global-exclusivity claim the hybrid pipeline never made; it now states
  the property the test is named after — a folded **lexical** match — and bounds the rest by asserting that every
  other hit is non-lexical, which is a falsifiable statement about ranking behaviour rather than a relaxation.

No visibility condition, permission check, threshold, normaliser or ranking rule was touched to make any test pass.

### I.6 Cross-source impact

The full unit suite is what answers this: Core `USER`, `hr.leave-request`, `hr.mission-request`,
`hr.attendance-record`, `hr.employee-directory`, the platform descriptor contract, tenant identity/visibility and the
shared lexical/semantic retrieval specs all ran and are green, except the baseline rows in §I.2. No source other than
`correspondence.letter` was modified — the phase's change set is a test file and this report.

---

## J. Performance and cost

Everything here is a measurement from the disposable run, not an estimate.

### J.1 Corpus and passages

| Measure                                          | Value                                      |
| ------------------------------------------------ | ------------------------------------------ |
| synthetic tenants                                | 3 (A, B, C)                                |
| synthetic Letters created for the date cases     | 11 (8 in A and B, 3 in C)                  |
| dated eligible Letters (tenant A fixture set)    | 4                                          |
| undated Letters (drafts)                         | 2 (one per tenant A and C)                 |
| `#d` rows created by the first tenant-A backfill | **4**                                      |
| `#d` rows corrected                              | 1 (same row, new text)                     |
| `#d` rows removed                                | 1 (cleared) + 1 (trash) rebuilt on restore |
| duplicate `#d` rows after a second backfill      | **0**                                      |

### J.2 Embedding work

| Measure                                                 | Value                                             |
| ------------------------------------------------------- | ------------------------------------------------- |
| embedding **items** attributable to the date family     | **1 per dated letter**                            |
| embedding **requests (batches)**                        | batched by the writer — one batch is not one item |
| documents re-embedded because they were already correct | see §F.6: yes, by pre-existing writer design      |

### J.3 Timings

| Operation                                                | Wall clock                                              |
| -------------------------------------------------------- | ------------------------------------------------------- |
| `GET /search` for a canonical date (HTTP, in band)       | **37 ms**                                               |
| the same letter by the compact spelling                  | **35 ms**                                               |
| Persian + Arabic-Indic digit probes (two queries)        | **66 ms**                                               |
| authorization matrix (four callers, four queries)        | **134 ms**                                              |
| cross-tenant isolation (four queries)                    | **63 ms**                                               |
| correction (PATCH + send + assertions)                   | **236 ms**                                              |
| clearing                                                 | **103 ms**                                              |
| soft delete + restore                                    | **210 ms**                                              |
| backfill CLI, first run                                  | **11 064 ms** (npm + ts-node + Nest bootstrap included) |
| backfill CLI, second run                                 | **11 011 ms**                                           |
| reconciliation test (backfill + reconciler + SQL census) | **18 975 ms**                                           |
| whole correspondence search e2e suite (88 tests)         | **106 158 ms**                                          |

The ~11 s floor for an operator command is process start-up, not work: the same command processes a bounded page of
50 letters by default (`MAX_SEARCH_PROJECTION_BATCH`), so a larger corpus costs more pages, not a slower query.

### J.4 N+1 analysis

- **Retrieval**: `authorize` re-reads the parent letters in **one** `findMany` for the whole candidate batch
  (`activeVisibleLetterWhere(scope)` + `id IN (...)`), then one more statement for the attachment side and one for the
  archive side. The DATE branch adds **no** read at all — it is decided from `row.letterDate` on a row already
  fetched, which the source file calls "the cheapest family in the adapter".
- **Backfill**: keyset pagination on `id` (never `OFFSET`), bounded batch, one `searchContent` write per passage.
- No full-table scan was added at query time; the GIN index on `searchVector` is what serves the date predicate, and
  the tsvector probe above is answered by it.

### J.5 What was deliberately not optimised

No threshold, weight, normaliser or ranking rule was changed. The one genuine inefficiency observed — the shared
writer re-embeds unchanged passages during a bulk backfill — is a platform-level design from Phase 2, is measured
above, and was **left alone** rather than "fixed" speculatively in a phase about a metadata passage.

---

## K. Production and development non-actions

```
PRODUCTION_BACKFILL = NOT_RUN
DEVELOPMENT_DATABASE_WRITES = NOT_RUN
PRODUCTION_DATABASE_WRITES = NOT_RUN
```

| Non-action                                                                            | Confirmed                                                                                |
| ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Production backfill executed                                                          | **no**                                                                                   |
| Ordinary development database written                                                 | **no** — `ariya-dev-postgres` (15433) never contacted                                    |
| `aria-erp-postgres` (5433) written or started                                         | **no** — still `Exited`                                                                  |
| Production `SearchDocument` rows modified                                             | **no**                                                                                   |
| Production MinIO identities/policies provisioned                                      | **no**                                                                                   |
| Production secrets or configuration changed                                           | **no** — the only credentials created are the disposable cluster's, in a gitignored file |
| Image built or published                                                              | **no**                                                                                   |
| Production service started or restarted                                               | **no**                                                                                   |
| Trash purge / physical deletion against a non-disposable system                       | **no**                                                                                   |
| Real customer, employee or document content used                                      | **no** — every fixture is synthetic and clearly artificial                               |
| Real tenant UUID taken from a production backup                                       | **no** — all tenant ids were generated by the suite                                      |
| Main worktree modified                                                                | **no** (§B.3)                                                                            |
| `git reset --hard` / `clean` / `stash` / branch switch / `add .` / amend / force-push | **none**                                                                                 |

The command is proven **only** against the independently verified disposable cluster. A production backfill remains a
separate, explicitly authorised act with a reviewed per-tenant plan.

---

## L. Final readiness statement

Five states, deliberately distinguished — none may be inferred from another.

| State                                                | Status                                                                                                                                                                                                             |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Phase 11 — feature implementation**                | **COMPLETE and committed** (`c1a7405`, report hash `0557d7d`). The date is a fifth passage family, metadata-only, with a stable identity and exact pruning.                                                        |
| **Phase 12 — real disposable PostgreSQL acceptance** | **COMPLETE.** Real retrieval of a dated letter through `GET /search` on PostgreSQL 16 + pgvector 0.8.7, lexical arm proven, authorization and tenancy proven, on a cluster whose identity was attested and pinned. |
| **Phase 12 — disposable tenant backfill**            | **COMPLETE for synthetic tenants A and C only**, using the exact documented command with `--no-content`; tenant isolation proven by row-level equality on tenant B.                                                |
| **Phase 12 — reconciliation**                        | **COMPLETE.** `findings: NONE`, exit 0, and independent SQL counts agree for a clean post-backfill tenant.                                                                                                         |
| **Future production backfill**                       | **NOT AUTHORISED AND NOT RUN.** Requires separate authorisation and a reviewed per-tenant execution plan.                                                                                                          |

**Not claimed:** the historical corpus is _not_ globally complete. Only the synthetic disposable tenants of this phase
were indexed. Letters in a real installation remain un-dated in the index until a separately authorised backfill is
executed and verified; until then "searchable by its official date" is true of _new and edited_ letters in that
installation, exactly as it was after Phase 11.

---

## M. Cleanup and retention

### M.1 What was created, and what was done with it

| Resource                                             | Created by this phase | Action                                     |
| ---------------------------------------------------- | --------------------- | ------------------------------------------ |
| container `aria-p12-e2e-postgres`                    | yes                   | **stopped, retained** (see M.2)            |
| container `aria-p12-e2e-minio`                       | yes                   | **stopped, retained** (see M.2)            |
| volume `aria_p12_e2e_pgdata`                         | yes                   | retained                                   |
| volume `aria_p12_e2e_minio_data`                     | yes                   | retained                                   |
| network `aria-p12-net`                               | yes                   | retained                                   |
| bucket `aria-p12-e2e` (inside the phase-owned MinIO) | yes                   | retained with the container                |
| `apps/api/.env.e2e` (phase-scoped, gitignored)       | yes                   | retained — needed to re-run the acceptance |

### M.2 Why the cluster is retained rather than deleted

The mission permits retention when it is useful for audit, provided the reason and exact ownership are recorded — and
that is the case here. This report quotes a live cluster identity (`7705305197771833382`), container ids and measured
timings; a reviewer who wants to re-run the acceptance needs exactly this environment, and deleting the volume would
destroy the only copy of the attested state. **Ownership is unambiguous**: both containers, both volumes and the
network carry the `p12` phase token in their names, exist on a dedicated bridge nothing else joined, and were created
by this phase in this session.

The containers are **stopped**, not removed, so nothing is left listening on 15545/19500. Re-starting them for a
re-run is a single `docker start` each.

### M.3 What was NOT touched

Retained Phase 10A rehearsal infrastructure (`aria-p10-rehearsal-pg`, `aria-p10a-e2e-minio`,
`aria-p10-rehearsal-proxy`), the Phase 10B/10C artifacts, `ariya-dev-*`, `aria-erp-*`, the portable copies, the
earlier `aria-e2e-postgres*` clusters and every ordinary development database were left exactly as found. No volume
was pruned, no `docker system prune` was run, and no trash purge job was executed.

### M.4 No secrets or fixtures in Git

`apps/api/.env.e2e` is gitignored and was never staged. The only tracked changes are the test file and this report;
neither contains a credential, a dump, an object key or synthetic document content belonging to a real party.
