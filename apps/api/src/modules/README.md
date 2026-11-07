# Business Modules

## Conventions

Independent business modules MUST live under `src/modules/<module-name>` and own:

- `prisma/<module-name>/schema.prisma`
- `prisma/<module-name>/migrations/`
- `src/modules/<module-name>/database/<module-name>-prisma.service.ts`
- `src/modules/<module-name>/database/<module-name>-prisma.module.ts`
- `src/modules/<module-name>/<module-name>.module.ts`

They MUST NOT import `database/prisma.service` or `PrismaModule` (Core Prisma).
They MUST NOT be imported by `CoreAppModule`.
Identity/RBAC/platform lookups MUST go through platform contracts/ports or
`ModuleClient`, never directly through Core internals.

### Persistence within a module

Persistence is its own layer inside a module, not the place a rule is decided
(Phase 51-HR-ARCH-1, following `cms/blog` and the same reasoning):

- exactly ONE `<aggregate>.repository.ts` per aggregate issues Prisma statements;
- no `.service.ts` injects the module's Prisma client — it calls a repository
  method instead, so a change to a domain rule and a change to a query never
  look the same in review;
- the tenant is the FIRST argument of every repository method and appears in the
  `where` of every query, so visibility is readable from the signature rather
  than inferred from an ambient actor;
- a repository translates nothing: no audit row, no domain exception, no
  lifecycle decision. `P2002` reaches the service, which is the layer that can
  explain it to an API client.

## Current modules

- `cms` — independent data owner with Core Identity coupling for protected routes.
- `correspondence` — Phase 50-MOD-CORR; independent database and persistence.
- `hr` — Phase 51-HR; independent database, own client, one repository per
  aggregate, guarded by `hr-isolation.spec.ts`.

### Correspondence in Global Search (PHASE SEARCH-CORRESPONDENCE-1, extended by -2)

One source, one entity, and — since PHASE SEARCH-CORRESPONDENCE-2 — one card per letter:

| Fact              | Value                                                                                                                                                                                   |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Source key        | `correspondence.letter`                                                                                                                                                                 |
| Owning entity     | `Letter` (the canonical letter record)                                                                                                                                                  |
| Owning database   | `correspondence_db` (the platform's index stays in `core_db`)                                                                                                                           |
| Adapter           | `letter-search-source.service.ts` (`SearchSourceAdapter` via `SEARCH_SOURCE_PORT`)                                                                                                      |
| Body extraction   | `letter-body-text.ts` — `sanitize-html` (already a dependency of this app), two passes, no regular-expression parsing                                                                   |
| Passage identity  | `letter-search-passages.ts` — `${letterId}#${index}`, `MAX_LETTER_SEARCH_CHUNKS`                                                                                                        |
| Authorization     | `correspondence-visibility.ts` — the SAME predicate the lists, the bounded correspondence search and the attachment/signature reads use; re-read per candidate, batched once per search |
| Availability gate | **none declared**, because the module has no `@RequiresModule`/`@RequiresFeature` on any route — see the descriptor comment                                                             |
| Identifier format | `correspondence-letter-number` (`AR-<JalaliYear>-<5 digits>`, minted by `LetterNumberService`)                                                                                          |
| Destination       | `/home/correspondence/:id` (the existing letter detail page)                                                                                                                            |

**Indexed fields** — the official letter number, the subject, the free-text category, the status
DISPLAY label, and the READABLE TEXT of `bodyHtml`, split into passages of at most
`MAX_SEARCH_CONTENT_FIELD_LENGTH` characters so the whole body is lexically searchable. Passage 0 carries
the four metadata fields; later passages carry body text only, so metadata is never repeated into every
vector.

**Why body text may be indexed at all.** `GET /correspondence/:id/content` returns `bodyHtml` after
`resolveViewerEdge`, whose four edges — sender, TO/CC/BCC recipient, referral target, and tenant manager
(ordinary letters, plus محرمانه only with `correspondence.confidential.read`) — are EXACTLY the branches of
`visibleLetterWhere`. The adapter's predicate is `activeVisibleLetterWhere` (that rule plus `deletedAt:
null`), i.e. a SUBSET of the content-read rule: every actor who can retrieve a letter through Global
Search can already read its whole body on the letter's own page. The module's lists have always returned a
body EXCERPT on the same rule, so no metadata-only audience exists.

**Excluded by construction** — attachments and their file names, OCR, recipients and referral identities
(BCC included), referral instructions, tracking metadata, signatures, `sendKey`, `lastSendError`, the raw
status enum member, `classification`/`urgency`, and everything the extractor refuses: `script`/`style`
content, HTML comments, hidden elements (`hidden`, `aria-hidden`, `display:none`, `type=hidden`),
form-control values, embedded `data:` payloads and all attributes (`alt`, `title`, `data-*`, URLs).

**Long bodies.** `Letter.bodyHtml` is bounded by a DB CHECK at 200 000 characters; that is ~100 passages,
inside `MAX_LETTER_SEARCH_CHUNKS`. Lexical coverage is COMPLETE (a phrase in the last paragraph is
findable). Semantic coverage is per PASSAGE — one `SearchDocument` row holds one vector, so a long letter
uses several vectors and costs several embedding calls; nothing claims that one vector represents a
200 000-character letter.

**Lifecycle triggers** — create, edit (body included), workflow transition, send, soft-delete (every
passage withdrawn), restore (re-projected). A refresh PROJECTS the new passages, then prunes the tail of the
range, so a body that shrank cannot leave a stale passage behind; a FAILED projection skips the prune and
leaves the previous complete projection in place.

**Backfill and reconciliation (operators)** —
`npm run search:backfill:correspondence -- --dry-run` counts the work, then the same command without
`--dry-run` rewrites existing letters through the production path (idempotent; `--tenant=<uuid>`,
`--batch=<n>`, `--max=<n>`). `npm run search:reconcile:correspondence` is READ-ONLY and reports missing
passages, stale `sourceUpdatedAt`, tenant mismatches, trashed letters that still hold a projection and
orphan passages — counts and entity ids only, never letter text. Exit code 2 means the index diverges.

**Cross-database honesty** — `correspondence_db` and `core_db` share no transaction. A failed projection
write leaves a STALE index row, never a leak: search re-reads the authoritative letter under the current
predicate on every query, so an orphan or stale row resolves to nothing. **No physical purge exists**:
`trash-purge.job.ts` marks `TrashItem.purgedAt` and deliberately preserves the entity until Stage C, so a
purged-letter orphan projection cannot arise today.

### HR layering (Phase 51-HR-ARCH-1B)

HR is split into four tiers, and the direction between them is enforced by
`hr-application-boundaries.spec.ts`:

```
controller → application service → repository → HR database client
                     ↘ domain (pure) ↗
```

- `hr/domain/` holds the rules that need no database, no request and no tenant
  to give the same answer: interval parsing, formatting and the strict successor
  ordering (`employment-interval.ts`), and the ancestor-walk cycle decision
  (`organization-hierarchy.ts`). **A domain file imports NOTHING** — not NestJS,
  not Prisma, not a repository, not an audit service — and the guard asserts zero
  import specifiers per file, so a rule is testable without a container and
  without a fake Prisma driver.
- an application service owns orchestration only: it fetches, decides the HTTP
  status, and writes the audit entry. It never talks to Prisma and never carries
  a transport type; the domain returns DECISIONS and the service maps them to the
  same exceptions it threw before the extraction.
- a controller delegates to a service and never reaches persistence.
- a repository is the only tier that talks to `HrPrismaService`, and every
  tenant-owned read takes `tenantId` as its FIRST parameter (asserted, §17).

Nothing about enforcement changed: the interval-overlap `EXCLUDE` constraint, the
composite tenant foreign keys and `OrganizationUnit_no_cycle_guard` remain the
real guarantees. The domain and application tiers exist so an invalid request is
answered with a readable `400`/`409` before it reaches the database — they are
not a second, weaker copy of them.

## Legacy Core business modules (extraction candidates)

These are still loaded inside Core but are documented as extraction candidates:

- `calendar`
- `messaging`
- `support`
- `surveys`

They live directly under `src/` for historical reasons. New extraction phases
should move them to `src/modules/<module-name>` following the convention above.
