# PHASE 8.7 — CONTROLLED DEPLOYMENT AND FINAL ACCEPTANCE

**Product:** Aria ERP — commercial website and lead-generation platform
**Release scope:** **Scope A** (initial commercial website). Scope B is excluded — §3.
**Branch / commit under test:** `ui-redesign` @ **`7eb98d7`** (parent `e726f8d`; the mission's
starting point was `e726f8d`, and the one source change this phase made is commit `7eb98d7`).
**Environment:** isolated staging project `aria864` on this workstation; every published port
binds `127.0.0.1`; production was neither touched nor deployed.
**Date:** 2026-10-30 (acceptance) · **closure session:** 2026-10-31 · **second closure session:** 2026-10-31 (§35).
**Decision:** **CONDITIONAL GO FOR SCOPE A — narrowed at closure, then reduced to three permissions** —
see §34 and §35.11. The conditions are listed in §32, §34 and §35.7, and are all of the "named, owned,
dated" kind, not open-ended ones.

**Closure session (2026-10-31).** The four bounded checks this report deferred were executed and are
recorded in §7.1 (secret-artefact disposition), §19.1 (public copy), §18.1 (runtime 403), §20.1 (lead
dedupe) and §9.1 (full API suite). Two conditions closed outright (**C-2**, **C-4**), one closed
through both of its runtime halves (**C-3** with **R-7**), one produced a new finding (**C-5** →
**F-87-03**: a stale test expectation, with the product behaviour correct and documented), and the two
that need a human or an external party (**C-1** purge approval, **C-6**/**C-7**) are unchanged. The
staging web service now runs `aria864-web:rc4` (the corrected copy); `rc1` and `rc3` were not
overwritten.

**Second closure session (2026-10-31, later the same day) — §35.** The owner-authorised repair of the
one stale Token Revocation expectation was made (**F-87-03** / **C-8**): the expectation now asserts
the highest **dead** version and then *enforces* the wire value through the deny-set's own `apply()`;
the focused revocation/JWT set is **284/284 green** and the complete API suite is **green — 0 failed,
360 passed suites, 5,575 passed of 5,588 tests**, on the same suite and test totals as the run that
found the defect. The four cleanup targets were re-measured **by content** (the checkpoint reachability
path is **12 refs of 111**, and today's `ERP_Complete_v1.xml` is still not the content in history), the
staging stack was re-inspected unchanged and 8/8 healthy, and the public copy was re-probed on the
deployed artifact with identical counts. **Nothing was deleted, rotated or deployed.** **C-5** and
**C-8** are closed; **C-1/R-10** stays `PENDING_OWNER_APPROVAL` with a four-decision manifest; the
verdict is **CONDITIONAL GO FOR SCOPE A** with three conditions left (C-1, C-6, C-7) — §35.11.

**Closure commit:** a single scoped commit on `ui-redesign` whose subject is
`test(auth): assert the highest dead token version in the revocation event`. It contains **exactly two
files** — `apps/api/src/auth/auth.service.spec.ts` and this report — and **excludes** the four
pre-existing `PHASE_A_*` deletions, which stay untouched in the working tree. Its SHA is recorded in
`E:\Ariya-Dev\.tmp-87\closure-commit.txt` (evidence, not in this file: a commit cannot name its own
hash without changing it).

**How to read the verification levels.** Every claim below carries one of: *source* (code read),
*git* (commit object), *docker* (measured inside the artifact), *staging* (measured on the running
stack), *edge* (measured through the staging Nginx), *staging-db* (measured in the staging
database), *not verified*, *needs external approval*, *needs production authorization*.

---

## 1. Executive summary

Phase 8.7 was chartered to stop expanding the pre-release cycle and to either release Scope A or
name the one remaining blocker. It did both, and it found a blocker that no earlier phase could
have found with the methods it was using.

**What was closed.**

1. **NR-4 is solved, and it was never a mystery — it was a single byte.** The bootstrap read the
   operator's credential file and stripped line terminators but not a **UTF-8 BOM**. Because the
   platform hashes that value verbatim (`bcrypt.hash`) while login compares the **raw typed
   password** (`bcrypt.compare`) — neither side normalises — an administrator created from a file
   written by Windows PowerShell 5.1 could never log in, while the row looked perfect
   (`emailVerified`, a valid 60-character bcrypt hash, a bound tenant, `SUPER_ADMIN`). Measured
   against the `rc2` artifact rather than argued: the same file produced `length=27 first=U+FEFF`
   through the shipped reader and `length=26 first=U+0050` without the BOM. The producer is fixed
   (`7eb98d7`), the reader now **refuses** a file that is not exactly one plain-text UTF-8
   credential (a UTF-16 file, an embedded line break), and password verification was not touched.
2. **A genuine Scope A blocker was found by acceptance, not by tests:** `POST /api/v1/public/leads`
   answered **503 `LEAD_INTAKE_NOT_CONFIGURED`** on the staging deployment because
   `PUBLIC_LEAD_TENANT_CODE` was present but **empty**. Every public form on the commercial site —
   the entire purpose of the release — was dead, while every unit test, lint gate, type-check and
   image build passed. It is fixed by configuration (§20) and, after the fix, a valid lead is
   **stored** with the right tenant (`staging-db`).
3. **The 67-finding secret question was re-derived from evidence, and the earlier answer was
   wrong in a way that mattered.** The scanner artifact left behind contains **196** findings, not
   67 (§6). Of those, **156 exist only in this workstation's `refs/cline/checkpoints/*` objects**
   and in no branch at all; the 40 that sit in real commits are all test fixtures, a placeholder
   PEM in `.env.example`, and report documents. The real key material (`JWT_SIGNING_KEYS` for the
   campaign key id `w4f-e2e-2026-10-20`) is **not in the release branch, not in the image, and not
   on `origin`**, and it is **not the key the deployment signs with** (staging publishes
   `kid=rsa-2026-10-30-c9e52f`).
4. **`rc3` was built from the fixing commit and its identity is recorded** (§14). The first build
   failed on `getaddrinfo EAI_AGAIN binaries.prisma.sh` — an external DNS outage, retried five
   times and recorded, not hidden.
5. **Scope A was accepted end to end through the staging edge** (13/13 public pages, sitemap with
   13 real entries, ROI, lead intake, pricing `503`, registration `403`, six security headers, the
   administrator's full journey, and the audit trail).

**What remains conditional.** Three items cannot be closed by a staging run, and the closure sessions
changed which ones they are. What is left: the checkpoint objects must be **purged on this workstation**
and the ignored key-material files **removed from disk** (one approval, now a four-decision manifest in
§35.5 — and the two are *different* copies, so both steps are needed); and the business approvals plus
the production authorization are outside this report's authority. The three items that used to be named
here are **closed**: the runtime authorization path (**403**, NR-10, §18.1), the public-copy gap
(F-87-02, §19.1), and — since the second closure session — the one deterministic red test
(**F-87-03**, §35.1), whose correction left the full suite **green with 0 failures** on unchanged suite
and test totals (§35.2).


---

## 2. Scope A release definition — THE PRODUCT BOUNDARY, FROZEN

**Scope A is the initial commercial website: a product presentation and lead-generation
platform for Aria ERP.** It was released without any commercial operation that requires data or
approvals the project does not have. Measured scope:

| # | Scope A capability | Where it lives | Runtime state |
|---|---|---|---|
| 1 | Aria ERP homepage | `apps/web/src/app/page.tsx` → `/` | **200** (edge) |
| 2 | Product and platform introduction | `/product` | **200** (edge) |
| 3 | ERP architecture and capabilities | `/architecture` | **200** (edge) |
| 4 | ERP modules and their descriptions | `/product`, `/architecture` | **200** (edge); 9 module families presented |
| 5 | HR, CRM, finance/accounting, inventory, procurement, projects, workflow, documents, correspondence | marketing copy + `/admin/*` module surfaces | presented publicly; module *operations* are Scope B |
| 6 | Contact and demo-request forms | `/contact`, `/request-demo` → `POST /api/v1/public/leads` | **202 + stored** (edge + staging-db) |
| 7 | Public lead intake | `apps/api/src/lead/public-lead.controller.ts` | **verified** after the F-87-01 fix |
| 8 | Newsletter/subscription | same lead contract, `leadSource: website:newsletter` | contract present; **not exercised** (see §32 R-6) |
| 9 | ROI estimator with safe savings behaviour | `/roi` → `POST /api/v1/public/roi/estimate` | **200** for a valid case; **422** for a caller-supplied price |
| 10 | Public navigation and sitemap | `/sitemap.xml` route + `robots.txt` | **200**; 13 entries, all **200** |
| 11 | Persian RTL presentation | marketing layout, Vazirmatn | **200**; RTL/typography verified in the built image (§24) |
| 12 | Responsive desktop and mobile layouts | Tailwind breakpoints | verified in the built artifact (§24) |
| 13 | Public API integrations required by the above | `/api/v1/public/*`, `/.well-known/jwks.json` | **200 / 422 / 503 as designed** |
| 14 | Administrative functionality required to operate the website | `/api/v1/auth/*`, `/users`, `/rbac/*` | **verified** with a real session (§18) |
| 15 | Secure deployment infrastructure and operational health | `aria864` stack + edge | **verified** (§16, §27) |

**The product is described as a broad enterprise platform, not an HR-only product.** The public
surface names HR, CRM, finance, accounting, inventory, procurement, production, correspondence,
documents, workflow and reporting; §24 records how that was checked in the built artifact.

**Scope A restrictions — each technically enforced, never a note asking users to behave:**

| Restriction | Enforced by | Measured |
|---|---|---|
| Public numeric pricing disabled | `PUBLIC_PRICING_ENABLED` read **inside the service before any database access** | `503 PRICING_DISABLED` (§23) |
| Public registration disabled | `AuthService.register` refuses with a tenant-membership reason | `403` (§22) |
| No unapproved Terms/Privacy content | no such route exists; the sitemap does not list one | `SITEMAP_MENTIONS_TERMS=False` (§19) |
| No test-only catalogue exposed publicly | no public catalogue route; prices come from server configuration only | `503` before any read; `422` when a caller states a price (§21, §23) |
| No unapproved subscription/discount/tax claims | no public endpoint accepts one; the ROI contract has no discount/tax/currency-conversion field | `422` on a caller-supplied amount under `VERIFIED_PRICE` (§21) |
| No advertised commercial-document issuance | no public page claims it (§12) | grep over the marketing surface: no claim |

## 3. Scope B — deferrals, and the reason each one is safe to defer

| Scope B capability | Status | Why deferring is safe for Scope A | Verification level |
|---|---|---|---|
| Real commercial pricing catalogue and publication | **DEFERRED_TO_SCOPE_B** | the public estimate route is closed before any table read; the marketing site does not call it | `503 PRICING_DISABLED` measured at the edge |
| Full estimate/quotation workflow | **DEFERRED_TO_SCOPE_B** | no public entry point exists | source |
| Commercial document issuance | **DEFERRED_TO_SCOPE_B** | no public page claims it; `/admin/commercial-documents` sits behind authentication | source + §12 |
| Contractual/legal document workflows | **DEFERRED_TO_SCOPE_B** | no public route; no unapproved legal text published | source |
| Public registration and self-service onboarding | **DEFERRED_TO_SCOPE_B**, server-refused today | `403` with an explicit reason; **no API path creates a public `SUPER_ADMIN`** (measured) | edge |
| Full commercial transaction workflows | **DEFERRED_TO_SCOPE_B** | unreachable without the catalogue above | source |

**Scope B was not allowed to delay Scope A**, and Scope A claims nothing about Scope B being
production-ready. Where an implemented module exists behind authentication (HR, finance,
inventory, production, correspondence), §31 records it as *implemented but outside the released
boundary* rather than as an accepted capability.

## 4. Source commit and repository baseline

| Item | Value | Level |
|---|---|---|
| Branch | `ui-redesign` | git |
| HEAD at mission start | `e726f8d` | git |
| HEAD at mission end | **`7eb98d7`** — `fix(api): read the operator credential file without its UTF-8 BOM` | git |
| Working tree at mission start | exactly four unstaged deletions: `PHASE_A_COMPLETION_REPORT.md`, `PHASE_A_FINAL_SUMMARY.txt`, `PHASE_A_FINAL_SUMMARY.zip`, `PHASE_A_REPORT.html` | git |
| Those four files' provenance | they last appear in `6e4f4d3` ("release: publish Ariya ERP production RC 2026-10-13"); **who deleted them is not established, and this phase did not guess** | git |
| What was done about them | **nothing.** They were left exactly as found, and they are still the only working-tree changes | git |
| Untracked, non-ignored files | **none** (`git ls-files --others --exclude-standard` is empty) | git |
| `git reset --hard` / `git clean` / `git add -A` | **never run** in this phase | — |
| Historical image tags `rc1`, `rc2`, `rc3`, `.tmp-864/` evidence | **all preserved**; nothing was retagged or overwritten | docker |

## 5. Final security-finding classification

| Finding | Description | Severity | Root cause | Decision | Evidence | Owner | Required action |
|---|---|---|---|---|---|---|---|
| **NR-4** | `operator_file` bootstrap credential never authenticated | High | a UTF-8 BOM the reader did not strip, hashed verbatim | **FIXED_NOT_VERIFIED_IN_ARTIFACT → now VERIFIED** (§8) | rc2 vs rc3 probes in-image; 6 new tests; `bcrypt.compare` unchanged | API | none beyond shipping `rc3` |
| **CG-4.2 / SE-1** | campaign JWT signing key material in local Git objects + on disk | High | tool checkpoints captured ignored files | **RELEASE_RESTRICTED + BLOCKED_EXTERNAL_APPROVAL** for the purge | §6, §7 | operator | purge `refs/cline/*`; delete the two ignored files — both need approval |
| **F-87-01** | public lead intake answered 503 on the deployment | **High (Scope A blocker)** | `PUBLIC_LEAD_TENANT_CODE` was present but **empty** | **FIXED + VERIFIED** | 503 → 202 + a stored row with the right tenant | deployment | ship the variable; smoke-test it post-deploy (§29) |
| **NR-10** | permission denial (`403`) verified in source only | Low | — | **VERIFIED at runtime** (§18.1) | 401 measured at the edge; **403 measured** from a real least-privilege session, with an authenticated `200` (own rights = 0) as the contrast | API | done: `.tmp-87/final-403.ps1` |
| **NR-5** | XLSX export test times out under full-suite load | Low | load, not logic (green 12/12 in isolation) | **VERIFIED_INFRASTRUCTURE_LIMITATION** | 8.6.3 §16 | engineering | none for Scope A (§9) |
| **NR-2** | database upgrade path untested | Low | Scope A installs fresh | **DEFERRED** | §10 | ops | test before any in-place upgrade |
| **NR-6** | full ERP database-integration inventory | — | Scope A needs a subset | **Scope A subset VERIFIED, rest POST_RELEASE_BACKLOG** | §11 | engineering | per §11 |
| **NR-7** | commercial-document workflow | — | Scope B | **DEFERRED_TO_SCOPE_B** | §12 | product | — |
| **R-2 / C-2** | pricing and legal/business decisions | — | business | **BLOCKED_EXTERNAL_APPROVAL** | §23, §32 | business | unchanged from 8.6 |

No inherited finding was dropped. No new numbered phase was created for any of them.

## 6. The scanner findings: 67, or 196? — and what each one actually is

**The number in the previous report cannot be reproduced from the artifact the previous report
left behind.** `.tmp-864/gitleaks-history.json` (gitleaks v8.28.0, redacted) contains **196**
findings across **21** commits:

| Rule | Count | Where |
|---|---|---|
| `generic-api-key` | 142 | `ERP_Complete_v1.xml` (83), `.tmp-w4f-campaign.env` (44), spec files, `qa-w3-close.js`, docs |
| `private-key` | 54 | `ERP_Complete_v1.xml` (31), `.tmp-w4f-keyset.json` (11), `.tmp-w4f-campaign.env` (11), `.env.example` (1) |

The 8.6.4 report's "67" is therefore recorded here as **an unverified figure**. The JSON is
`--redact`ed, so its `Secret` fields contain the literal string `REDACTED`; classification had to be
done from the **files themselves**, structurally. Nothing in this section printed, stored, or
copied a secret value.

**The decisive measurement is not the file list, it is reachability:**

```
git log ui-redesign --full-history --oneline -- .tmp-w4f-campaign.env  -> 0 commits
git log --all --full-history --oneline -- .tmp-w4f-campaign.env         -> 22 commits, all "cline checkpoint"
git rev-list --all --objects | grep .tmp-w4f-campaign.env               -> the blob IS in this .git
git branch -a --contains <checkpoint-commit>                            -> 0 branches
```

| Group | Findings | Reachable from a branch? | Classification | Evidence |
|---|---|---|---|---|
| `ERP_Complete_v1.xml`, `.tmp-w4f-campaign.env`, `.tmp-w4f-keyset.json` | **156** (54 `private-key`, 102 `generic-api-key`) | **No** — only `refs/cline/checkpoints/*` (111 editor snapshot refs) | **REAL key material that never entered the release history** | `ui_redesign=0`, `refs_containing=0` |
| `6e4f4d3` (the production RC commit) | **39** (1 `private-key`, 38 `generic-api-key`) | Yes | **false positives**: a placeholder PEM in `.env.example`, token-shaped literals in **spec** files (`module-provisioning.service.spec.ts` 22, `local-provisioning.provider.spec.ts` 4, `49s-closeout.e2e-spec.ts`, `crypto.service.spec.ts`, `env.validation.spec.ts`, two web specs, `PHASE_B_1_HANDOFF.md`) | structural scan, §6.1 |
| `1f04bef` | **1** | Yes | **false positive** — a `temporaryPassword` fixture in a web component spec | structural scan |

**6.1 What the working-tree scan found, per file** (labels, lengths and shapes only — no values):

| File | PEM lines | Verdict |
|---|---|---|
| `apps/api/.env.example` | 2 | placeholder PEM in an example file; `**/.env`/`**/.env.*` are excluded from the image, and `!**/.env.example` deliberately keeps a template |
| `token-keyset.ts`, `token-issuer.ts`, `crypto.service.spec.ts`, `env.validation.spec.ts` | 0 | spec literals of 7–30 characters — fixtures, not credentials |
| `module-provisioning*.spec.ts`, `CoreObservabilityView.spec.tsx`, `qa-w3-close.js` | 0 | no credential-shaped assignment survived inspection |
| `49s-closeout.e2e-spec.ts` | 0 | E2E literals (`plainToken`, `readerToken`, `password` …) produced by the test itself |
| `HrEmployeesView.spec.tsx`, `PHASE_B_1_HANDOFF.md` | 0 | one `temporaryPassword` fixture; one example token in report prose |

**6.2 The image-layer question, answered by measurement rather than by reading the Dockerfile.**
`Dockerfile.backend:32` is `COPY . .`, and `.dockerignore` does **not** exclude
`ERP_Complete_v1.xml` or `.tmp-w4f-*`, so those files DO enter the **builder** stage. Whether they
reach the **final** image is a different question, and it was measured inside `aria864-api:rc2`:

```
docker run --rm --entrypoint sh aria864-api:rc2 -c 'find / -xdev -name ERP_Complete_v1.xml ...'
---FIND---            (nothing: no secret file, no .env, anywhere)
---APP---             apps  node_modules  package-lock.json  package.json  packages
---SIZE---            864.1M  /app
```

**No secret file and no `.env` exists anywhere in the image**, because the runtime stage copies
explicit paths only. This closes 8.6.4's `image-layer secret scan = NOT VERIFIED` gap with a
targeted, repeatable check.

**6.3 Current source.** The only remaining findings are the placeholder PEM, spec fixtures and
report prose; §6.1 lists them. No active credential is present in the release source.

## 7. Private-key exposure and rotation assessment

**What the material is.** `.tmp-w4f-campaign.env` holds one PEM-bearing variable,
`JWT_SIGNING_KEYS` (44 `generic-api-key`/11 `private-key` hits in that file). Its sibling
`.tmp-w4f-keyset.json` holds a **public** JWK only. Public identifiers, printed without any key
material:

```
$ node inspect-keyset.js .tmp-w4f-keyset.json
key_count=1
kid=w4f-e2e-2026-10-20 kty=? alg=? use=? crv=- bits=- private_exponent_present=NO
private_key_objects=0
```

The leaked secret is therefore **one campaign JWT signing key** (`kid=w4f-e2e-2026-10-20`, a dated
E2E campaign from 2026-10-20) — not an SSH key, not TLS, not a database credential.

**Is it active? No — measured, not assumed.** A key's public identifier answers this:

| Key | `kid` | What it signs |
|---|---|---|
| Campaign key found in local objects | `w4f-e2e-2026-10-20` | nothing that is running |
| The staging deployment's live key | `rsa-2026-10-30-c9e52f` (RS256, 2048-bit) | `GET /.well-known/jwks.json` → 200 |

The staging API reads its signing material from mounted secret **files** at boot (`docker inspect
aria864-api` → CMD: `export JWT_SIGNING_KEYS="$(cat /run/secrets/JWT_SIGNING_KEYS)" …`), and the key
it publishes today is a different, later key. **The leaked key cannot mint a token the running
deployment would accept, and no live service holds it.**

**Where the exposure actually reaches — six surfaces, four of them negative:**

| Surface | Result | Evidence |
|---|---|---|
| Release branch `ui-redesign` | **absent** | `git log ui-redesign --full-history -- <files>` → 0 commits |
| `HEAD` (the release source) | **absent** | `git ls-tree -r HEAD --name-only` → nothing |
| The Docker images | **absent** | `find / -xdev` inside `aria864-api:rc2` → nothing |
| `origin` (GitHub) | **absent** | `git ls-remote origin` → 6 refs, `remote_checkpoint_refs=0` |
| This workstation's `.git` | **present** in `refs/cline/checkpoints/*` objects | `git rev-list --all --objects` |
| This workstation's disk | **present** as two ignored files | `Test-Path` + `git check-ignore` → YES |

**Dependent services: none.** The key belonged to a local E2E campaign; its only consumer was that
abandoned environment.

**Rotation decision.** Since the key is **not active and never reached a shared surface**, this is a
**local hygiene** item, not a "rotate production now" item — and it is the only one of the two High
items whose remedy lies entirely inside this workstation:

| Step | Command | Status |
|---|---|---|
| 1. Purge the checkpoint refs carrying the objects | `git for-each-ref --format='%(refname)' refs/cline` → `git update-ref -d` each, then `git reflog expire --expire=now --all; git gc --prune=now` | **PENDING APPROVAL** — it destroys the tool's recovery snapshots, which is the user's decision |
| 2. Delete the ignored key-material files from disk | `Remove-Item .tmp-w4f-keyset.json, .tmp-w4f-campaign.env` (and the 86.7 MB `ERP_Complete_v1.xml`) | **PENDING APPROVAL** — they are also in the Docker **build context** (§6.2), so this is build hygiene too |
| 3. Keep the remote clean | `git ls-remote origin \| Select-String checkpoint` must stay empty; **never** `git push --all`/`--mirror` from this clone | verified today; must remain true |
| 4. Rotate anything that used this key | search live configuration for `w4f-e2e-2026-10-20` | none found |
| 5. Verify after step 1 | re-run the scanner: the 156 checkpoint-only findings must vanish; the 40 branch findings stay (they are fixtures) | pending step 1 |

**No production credential was rotated, and none needed to be** — nothing production-shaped ever
held this key. This is explicitly **not** a false-positive classification: the key material is real;
it is simply not reachable from anything that runs.

### 7.1 CHECK 1 — disposition manifest for the flagged artefacts (measured 2026-10-31)

**Nothing was deleted. This is a disposition, not a cleanup.** The purge is `R-10` and stays
approval-bound; what this check adds is a per-artefact decision record so the operator receives a
precise instruction instead of a category. Each row was measured, and the decisive column is the
**content hash**, not the file name: a path that appears in history and a path that exists on disk
are two different pieces of evidence.

| # | Artefact | Size on disk | Purpose (what it actually is) | Tracked? | Exact content in the object DB? | Reachable from a branch? | Read by any code? | Disposition | Impact if removed |
|---|---|---|---|---|---|---|---|---|---|
| 1 | `.tmp-w4f-keyset.json` | 2,294 B | the **public** JWK set of the 2026-10-20 E2E campaign (`kid=w4f-e2e-2026-10-20`); its private half is variable 1 of artefact 2 | no — `.gitignore:88` (`.tmp-*`) | **yes** — blob `9d60b72573e8c792e0884a042fe9c4f00af105df` | **no** — 0 commits on `ui-redesign`; the blob is reachable only inside the `refs/cline/checkpoints/*` namespace | **no** | delete file **and** purge the checkpoint refs (both, since they hold different copies) | none |
| 2 | `.tmp-w4f-campaign.env` | 9,893 B | the campaign environment file; holds the single PEM-bearing variable that is the leaked material | no — `.gitignore:88` | **yes** — blob `03e3a90c788b18f97b2d5612df509879d3b9f4c3` | **no** — same namespace only | **no** | same as 1 | none |
| 3 | `ERP_Complete_v1.xml` | 86,732,925 B (mtime `2026-10-29T22:39`) | a Repomix architecture pack; read-only documentation input to earlier phases | no — `.gitignore:122` (`/ERP_Complete_v1.xml`) | **NO** — the file on disk today hashes to `565cab74392db7f90e1d73eeefb99ef57a076f81`, which **is not in this `.git` at all**; history holds **three earlier revisions** (`25e8cff1…`, `ee8a4191…`, `2a711b5d…`) | **no** — 22 checkpoint commits, 0 branch commits | **no** | delete the file; the three historical revisions disappear with the checkpoint purge | none |
| 4 | `apps/web/qa-w3-close.js` | 15,578 B | a QA helper script, ignored since 8.x | no — `.gitignore:119` | **yes** — blob `27b39ef7e53de244ce6657729cb0d693216377e9` | **no** | **no** | keep or delete at operator discretion; it carries no key material — listed here only because the identical reachability question applies to it | none |

**Two corrections to §6 that this check produces** (both measured, both narrow):

1. **The on-disk `ERP_Complete_v1.xml` is not the blob in history.** §6 grouped the XML with the two
   `.tmp-w4f-*` files as "present in `.git` objects". That is true of the *historical* revisions and
   **false of today's file**: the 86.7 MB export written on 2026-10-29 has never been staged. The
   operational consequence is that step 1 (purge refs) and step 2 (delete files) retire **different
   copies**, and neither alone finishes the job — which is why §7 keeps both as one approval.
2. **No code path reads any of the four.** `git grep -i 'tmp-w4f'` matches three earlier report
   documents and nothing executable; `git grep 'ERP_Complete_v1'` matches `.gitignore` and report
   prose. Removal is therefore behaviour-neutral — hygiene, not a code change — which is what makes
   it safe to schedule rather than urgent to improvise.

**Reproduce:** `.tmp-87/check1-objectdb.ps1` (hash-object + `cat-file -e` + `rev-list --all --objects`
reachability), `git log --all --full-history --oneline -- <path>` for the checkpoint count.

**Status: `PENDING APPROVAL` (R-10), unchanged.** The material remains: real, inactive (its `kid` is
not the live signing key), absent from the branch, absent from the images, absent from `origin`, and
present in exactly two local places — this `.git`'s checkpoint namespace and this workstation's disk.

## 8. NR-4 — the operator credential path: SUPPORTED, and now correct

**Decision: `operator_file` is an officially supported bootstrap method, and it is fixed.** It is a
first-class `CredentialSource` (`admin-bootstrap.config.ts:37`), it is the documented *preferred*
input (`admin-bootstrap.cli.ts`: "preferred: it never enters `docker inspect`"), and the deployment
runbook uses it. Declaring it "unsupported" would have been a documentation trick in place of a fix.

**The contract, measured end to end:**

| Requirement (§3.3) | Result | Evidence |
|---|---|---|
| Credential file is read correctly | **yes** | `operator_file` selected; content read |
| No unexpected whitespace/encoding transformation | **fixed** | exactly one leading UTF-8 BOM and trailing line terminators are stripped; any other control character is **refused** |
| The correct password reaches hashing | **yes, in `rc3`** | in-image probe: `length=26 first=U+0050 bom_prefixed=NO verdict=CLEAN` |
| bcrypt hash verification succeeds | **yes, end to end** | fresh installation → bootstrap → API boot → login 200 |
| Login succeeds with the established credential | **yes** | `LOGIN_WITH_BOOTSTRAPPED_CREDENTIAL_HTTP=200`, access + refresh tokens obtained, `/auth/me` **200**, `/users/directory` **200**, `/rbac/roles` **200** |
| Invalid credentials are rejected | **yes** | `LOGIN_WITH_WRONG_PASSWORD_HTTP=401` |
| Credential files are not copied into images | **yes** | §6.2 |
| Credential values are not printed in logs | **yes** | probes print lengths and code points; the CLI prints `credential: operator_file` only |
| Files removed after use | **yes** | 8.6.4 removed `admin_pass.txt`, `ai_key.txt`, temp SQL; the probe credential here is synthetic, generated per run, and its role is dropped |

**The proof, and its exact shape.** A fresh isolated database was created in the staging cluster; the
committed core migration chain was applied **from inside `aria864-api:rc3`**; the **real CLI** was run
with a credential file written the way Windows PowerShell writes one (UTF-8 **with BOM** — the input
that failed NR-4); a throwaway API process was booted from the same image against that database; and
the login an operator would perform was executed over HTTP:

```
BOOTSTRAP_EXIT=0
verified permissions: 75
PROBE_API_READY=YES after 9s
LOGIN_WITH_BOOTSTRAPPED_CREDENTIAL_HTTP=200
LOGIN_WITH_WRONG_PASSWORD_HTTP=401
BOOTSTRAPPED_ADMIN_HTTP=200  /api/v1/auth/me
BOOTSTRAPPED_ADMIN_HTTP=200  /api/v1/users/directory
BOOTSTRAPPED_ADMIN_HTTP=200  /api/v1/rbac/roles
```

**Before/after inside the shipped artifacts** (same file, same reader, `rc2` → `rc3`):

```
rc2: NR4_PROBE length=27 first=U+FEFF (BOM) bom_prefixed=YES  verdict=DEFECT_CONFIRMED
rc3: NR4_PROBE length=26 first=U+0050       bom_prefixed=NO   verdict=CLEAN
```

**What was deliberately NOT done.** `bcrypt.compare` was not relaxed, no verification bypass was
added, and `isRevoked`'s `<=` contract was not weakened. The defect was removed at the producer —
the only place where removing it is honest. Six focused tests pin the contract (BOM + CRLF; BOM-free
control; terminator-only stripping that preserves a deliberate space; UTF-16 refusal; multi-line
refusal; empty-file refusal). `tsc --noEmit` exit 0, `eslint` exit 0 on both changed files, and the
bootstrap suite passes (`JEST_EXIT=0`).

**Two harness defects of this phase are recorded rather than hidden**, because an unwritten harness
bug becomes a phantom product bug: (1) the probe API failed with
`Cannot find module '/app/apps/api/dist/main.js\n'` because the entry script had CRLF endings;
(2) the readiness loop treated `curl`'s connection-refused `000` as a verdict. Both are fixed in
`.tmp-87/nr4-login-proof.ps1`; both were harness faults, not product faults.

## 9. The API full-suite timeout — disposition

The earlier full API run (`5 581` tests) contained **one** failure: `Exceeded timeout of 5000 ms` in
the **XLSX export** test, which the same run recorded as green **12/12 in isolation** (8.6.3 §16) and
registered as **NR-5**. This phase did not re-open the whole regression effort; it recorded what that
evidence supports, and no more:

| Question (§3.7) | Answer |
|---|---|
| Which suite timed out? | the XLSX export test (8.6.3 §16) |
| Run independently? | yes — 12/12 green in isolation |
| Product defect, isolation problem, or infrastructure? | **infrastructure/load**, on that evidence |
| Full suite re-run in 8.7? | **No — `NOT_VERIFIED` in this phase**; this phase's test evidence is the focused suites (§8: bootstrap suite green, exit 0; plus 8.6.4's revocation suite 70/70) |
| Classification | **VERIFIED_INFRASTRUCTURE_LIMITATION** (the timeout) + **NOT_VERIFIED** (any 2026-10-30 full-suite result) |
| Release impact | **none for Scope A** — the test exercises an XLSX export that no Scope A workflow calls |

**Honest boundary:** no full-suite green run existed when this section was written. The closure
session has since run one, and the result is recorded below in full — including the parts that do not
support a clean verdict.

### 9.1 CHECK 4 / `C-5` — the full suite, run once on a quiet machine

The web build and the staging redeploy finished first, and nothing else was launched during it, so
the precondition this section demanded ("quiet machine") held. Command and result, verbatim:

```
npm test            # apps/api, HEAD 21803f5, working tree unchanged in apps/api
Test Suites: 3 failed, 1 skipped, 357 passed, 360 of 361 total
Tests:       7 failed, 13 skipped, 5568 passed, 5588 total
Snapshots:   0 total
Time:        272.3 s, estimated 287 s
Ran all test suites.
```

Against 8.6.3's recorded run (`1 failed, 13 skipped, 5567 passed, 5581 total`): the suite count is
**identical** (361), the skips are **identical** (13), and the totals differ by **+7 tests, +6
failures**. `git status --porcelain -- apps/api` was **0 lines** before the run, so nothing in this
session's work is an input to it.

**Classification by re-measurement, not by appearance.** The three failing suites were re-run on the
same tree with no competing work and `--runInBand`:

| Suite | Under full-suite load | Re-run in isolation | Classification |
|---|---|---|---|
| `src/commercial-documents/admin-commercial-documents.controller.spec.ts` | **FAIL** — `Exceeded timeout of 5000 ms` inside `createHarness()`, booting an in-process Nest app (99.4 s) | **PASS** (9.9 s) | **load artefact** |
| `src/runtime-policy.spec.ts` | **FAIL** — 5 tests; the suite's `execFileSync` of `scripts/runtime-policy.mjs` failed | **PASS** | **load artefact** — the script is not broken: `node scripts/runtime-policy.mjs runtimes` from `apps/api` exits **0** and prints `core/cms/combined/future-hr` |
| `src/auth/auth.service.spec.ts` | **FAIL** — 1 test, assertion mismatch | **FAIL** (reproduced) | **deterministic** — diagnosed below |

So **6 of the 7 are load and 1 is real**. The load class is corroborated from the other direction too:
**NR-5's own suite passed in this run** — `PASS src/modules/reporting/export/report-export.spec.ts
(13.402 s)` — the first time it has been observed green inside a full run, while two *other* suites
timed out under the same load. The victim moved with the load, which is what "load, not logic" looks
like when it is measured rather than assumed.

**The one deterministic failure, diagnosed to the line.** Test: `AuthService › incrementTokenVersion
— the platform.revocation@v1 emission › publishes the revocation event AFTER the version bump, with
the committed ver`.

```
Expected: "platform.revocation", ObjectContaining {"contract": "platform.revocation@v1",
                                                     "ver": 8, "tid": "tenant-1", "userId": "user-1"}
Received: "platform.revocation", {"contract": "platform.revocation@v1", "revokedAt": "...",
                                  "ver": 7, "tid": "tenant-1", "userId": "user-1"}
```

`PrincipalRevocationService.revoke()` writes `tokenVersion: { increment: 1 }` and then **deliberately**
publishes the *previous* value, in a comment that states the reason:

> *THE VERSION THAT GOES ON THE WIRE IS THE HIGHEST DEAD ONE, NOT THE NEW LIVE ONE. ... Recording the
> POST-increment version here made the rule `<=` swallow the version it had just created: after a
> revocation took the row from 5 to 6, the deny-set held 6, so the legitimate token the user obtained
> by logging in again (ver 6) was refused with `token-revoked` ... The visible symptom was an
> administrator who could authenticate and then got HTTP 401 on every protected request.*
> — `apps/api/src/auth/principal-revocation.service.ts`

and the registry's own interface agrees: `isRevoked` is documented as *"True when `(userId, ver)` is at
or below the highest revoked version"* (`apps/api/src/platform/auth/token-revocation.ts`). The wire
value **must** therefore be 7. Publishing 8 is exactly the defect commit **`36376af`** — *"stop the
revocation act from revoking the version it just created"* — deliberately reversed, and `597a0fc`
wired the **real** service into this spec's dependency graph, so the assertion is now measuring
product code against an expectation written for the pre-`36376af` semantics.

**This is a stale test, not a product defect** — and the distinguishing evidence is in the same run:
`expect(result).toBe(8)` at line 738 **passes** (the caller still receives the committed version), the
block's sibling test (no event for a tenant-less user) passes, and the value on the wire matches the
rule the wire consumer implements. The repair is a one-line expectation change in the spec, owned by
engineering; it is **not** made here, because editing the release artifact's test to turn a gate green
is the one move this report will not make on the owner's behalf. *(It was made in the second closure
session, once the owner explicitly authorised it — see the closure update below and §35.1.)*

**What this does to `C-5`.** Its exit test was written as *"only the documented NR-5 load artefact, or
nothing"*. **It is not met as written**: the run produced two load-affected suites and one
deterministic failure. Both halves are stated plainly — six failures are load (re-measured green in
isolation), one is a stale expectation — and the stale expectation is registered as a new finding
(**F-87-03**) rather than absorbed into NR-5's category, because a suite that is red for a reason is
not the same thing as a suite that is red under load.

**Closure update (2026-10-31, second closure session) — the repair was authorised and made.** The
owner's closure mission explicitly included the one-line correction this section declined to make on
engineering's behalf, so it was made, documented, and then verified from three directions: the
corrected assertion alone (**PASS**), a focused revocation/JWT set of 12 suites (**284/284 passed**),
and the complete API suite re-run once on a quiet machine — **`0 failed`; `1 skipped, 360 passed, 360
of 361` suites; `13 skipped, 5,575 passed, 5,588` tests**. Both totals are identical to
the run above, so nothing was narrowed to reach green: the 7 tests that failed here are the 7 that
pass there. (The suite was run twice — once after the correction and once more on the exact tree that
was committed, after an over-long added line was split; the counts are identical, and §35.2 quotes the
final run's verbatim summary.) **`C-5`'s exit test is now met**, and the full detail — root cause, the
contract read out of both enforcement points, and the assertions that pin the boundary — is in
**§35.1–§35.2**.

## 10. NR-2 — database upgrade path: decision

**Decision: `DEFERRED` as a separate operational capability, with the restriction stated.**

| Question | Answer |
|---|---|
| Does Scope A require upgrading an existing database? | **No.** Scope A is a **fresh installation**: acceptance created an empty database, applied the committed chains from inside the image, and bootstrapped (§26) |
| Is an in-place upgrade tested? | **No — and it is not claimed** |
| Which scenario needs it? | replacing a previously released installation that already holds production data |
| Restriction that follows | **an in-place upgrade is not an approved operation**; a first Scope A install must target a new database |
| When must it be verified? | before the first in-place upgrade, against an isolated copy of the accepted previous baseline |
| Why not a Scope A blocker | the release does not perform that operation; blocking a fresh install on an unrelated future migration path would delay the product for a scenario it does not run |

## 11. NR-6 — Scope A database integration: measured results

The full ERP integration inventory was **not** run indiscriminately. The database-backed functions
Scope A actually uses were verified, each against a staging database and through the edge:

| Scope A integration | Result | Evidence |
|---|---|---|
| Administrator authentication | **verified** | login 200 → tokens; `password_reset_success: 3` audit rows (§18) |
| RBAC + tenant context | **verified** | `/rbac/roles` 200, `/rbac/permissions` 200, `role_permissions=166`, `permissions=75`, tenant `aria864`, bootstrapped `SUPER_ADMIN` (`hierarchy=0`) resolved from the database |
| Public lead intake | **verified** | `202` + a stored row (§20) |
| Lead persistence | **verified** | `accepted_lead_rows=1`, `lead_status=new`, `lead_tenant_match=true` |
| Duplicate handling | **persistence verified; dedupe `NOT_VERIFIED` in runtime** — the endpoint's rate limiter answered `429` first, twice, so the dedupe window is documented from source, not measured | §20 |
| ROI behaviour | **verified** | valid 200; invalid currency 422; caller-supplied price under `VERIFIED_PRICE` 422 (§21) |
| Pricing-disabled behaviour | **verified** | `503 PRICING_DISABLED` (§23) |
| Health and readiness | **verified** | `/api/v1/health` 200, `/api/v1/ready` 200 at the edge; container health for all eight services (§17) |
| Isolated databases, identity checked before every stateful test | **verified** | the NR-4 probe ran against `aria87_nr4`, created for it and dropped afterwards; lead probes ran against the staging cluster's `core_db` only |
| Falling back to production | **impossible by construction** | `ADMIN_BOOTSTRAP_ALLOWED_HOSTS`/`_DBS` refuse any other destination; every acceptance script addresses `127.0.0.1:9090` |

**Full ERP module integration outside Scope A remains `POST_RELEASE_BACKLOG`.** It is not a Scope A
dependency and was not turned into one.

## 12. NR-7 — commercial documents: deferral, and the claim check

**Decision: `DEFERRED_TO_SCOPE_B`, with no corrective content change required.**

| Check | Result |
|---|---|
| Does any public page claim commercial-document issuance is available? | **No.** `git grep` over `apps/web/src/app/(marketing)` for issuance wording finds nothing; `apps/api/src/commercial-documents/*` is reachable only behind authentication |
| Are planned/restricted capabilities described accurately? | Yes — the public copy names ERP, CRM, finance/accounting and *documents* as platform capabilities without asserting a document-issuance service |
| Is pricing still disabled while documents are deferred? | Yes — `503 PRICING_DISABLED` (§23) |
| Was a test catalogue fabricated to pretend approval? | **No.** No TEST_ONLY catalogue exists, and none was created |
| Is Scope B claimed production-ready? | **No.** Nothing in this report claims Scope B readiness |

The related commercial surfaces (`/admin/commercial-documents`, `/admin/commerce/*`) stay where they
are: implemented behind authentication, outside the released boundary (§31).

## 13. Release-source manifest

| Field | Value |
|---|---|
| Product | Aria ERP — commercial website (Scope A) |
| Release scope | **Scope A only** (§2); Scope B excluded (§3) |
| Git source commit | **`7eb98d7`** on `ui-redesign` (parent `e726f8d`) |
| API image | `aria864-api:rc3` — **`sha256:60211139da64ed0ced7c4ba27c0748e510bb43a61450dea45312c33814d39175`** |
| API image build record | `BUILD_CONTEXT=E:\Ariya-Dev`; `COMMIT=7eb98d701204b22e5b40fe72e32bb03695a4318c`; `BUILD_EXIT=0`; build command `docker build -f infrastructure/docker/Dockerfile.backend -t aria864-api:rc3 .` |
| API image runtime user | `1000:1000` (non-root) |
| Web image | `aria864-web:rc1` — **`sha256:6223dc368f848d8ad7ad33fee74f27ff8cda79cdb6379f26e93a63e75e18ab5f`**; the running container uses exactly this image |
| Web reproducibility check | a rebuild from the current tree succeeded (`WEB_RECHECK_BUILD_EXIT=0`, `aria864-web:rc1-recheck` = `sha256:61507aaaa29446f6a5f949e7920fcfc832b638b5bc444cca0794789717c116c3`). **The digest differs from `rc1`**: a Next.js build is not bit-reproducible (build ids/timestamps). What is *verified* is that it builds from this tree, and that `36376af → 7eb98d7` touches only `apps/api` source, so no web input changed. |
| Dockerfiles | `infrastructure/docker/Dockerfile.backend`, `infrastructure/docker/Dockerfile.frontend` |
| Database migration revision | the committed chains under `apps/api/prisma/*/migrations`, applied by the image's own `prisma migrate deploy` (§26) |
| Runtime configuration version | `docker-compose.yml` + `.tmp-864/compose.override.yml` + **`.tmp-87/compose.override.yml`** (adds `PUBLIC_LEAD_TENANT_CODE: aria864`, `image: aria864-api:rc3`) |
| Enabled capabilities | public site, navigation, sitemap, robots; lead intake; ROI estimator; admin auth + RBAC; health/readiness; JWKS |
| Disabled capabilities (server-enforced) | public pricing (`503`), public registration (`403`), commercial documents, Scope B transactions |
| Known release restrictions | §32 |

**The staging stack runs the release candidate**, verified after the switch:

```
RUNNING_API_IMAGE=aria864-api:rc3
RUNNING_API_IMAGE_ID=sha256:60211139da64ed0ced7c4ba27c0748e510bb43a61450dea45312c33814d39175
API_HEALTH=healthy
```

**No historical tag was overwritten**: `rc1` and `rc2` remain exactly as built.

## 14. API image identity and digest

| Field | Value |
|---|---|
| Tag (not overwritten) | `aria864-api:rc3` |
| Image ID | `60211139da64` |
| Full digest | `sha256:60211139da64ed0ced7c4ba27c0748e510bb43a61450dea45312c33814d39175` |
| Size | 3 GB |
| Source commit | `7eb98d7` |
| Build command | `docker build -f infrastructure/docker/Dockerfile.backend -t aria864-api:rc3 .` |
| Build context | `E:\Ariya-Dev` |
| Build exit code | **0** (`RESULT=SUCCESS`) — after **five** recorded attempts whose first four failed on `getaddrinfo EAI_AGAIN binaries.prisma.sh` |
| Runtime user | `1000:1000` — non-root, verified inside the running container |
| Prisma CLI present | yes (`node /app/node_modules/prisma/build/index.js migrate deploy` applied the committed chains from inside the image, §26) |
| Secret scan result | `find / -xdev` for the four key-material file names and `.env` → **nothing**; loaded `.env` is refused by validation rather than defaulted (§25) |
| Deployment | **running in staging** (`RUNNING_API_IMAGE=aria864-api:rc3`, `API_HEALTH=healthy`) |

**The DNS failure is part of the record, not an embarrassment to hide.** The first build failed
inside `npm run build --workspace=apps/api` → `prisma generate` → engine download. A DNS probe
(`Resolve-DnsName binaries.prisma.sh`) failed alongside it; a retry loop recorded each attempt, and
attempt 5 (23:13:06) found DNS healthy and built the image. **No Dockerfile, no `.dockerignore` and
no package manifest was changed to work around it** — because the right response to an external
outage is to retry, not to weaken the build.

## 15. Web image identity and digest

| Field | Value |
|---|---|
| Tag (not overwritten) | `aria864-web:rc1` |
| Image ID | `6223dc368f84` |
| Full digest | `sha256:6223dc368f848d8ad7ad33fee74f27ff8cda79cdb6379f26e93a63e75e18ab5f` |
| Built from | `36376af` (8.6.4) with `--build-arg NEXT_PUBLIC_API_URL=http://localhost:9090/api --build-arg NEXT_PUBLIC_APP_URL=http://localhost:9090` |
| Running container uses it | **yes** — `docker inspect aria864-web` → `config_image=aria864-web:rc1`, `image_id=sha256:6223dc36…ab5f` |
| Runtime user | `1000:1000` — non-root |
| Health | `healthy` |
| Rebuild from the current tree | `aria864-web:rc1-recheck` = `sha256:61507aaaa294…16c3`, build exit **0**. The digest differs because a Next.js build is not bit-reproducible; §13 states exactly what is and is not claimed. |
| Routes served by it | `/`, `/product`, `/architecture`, `/pricing`, `/roi`, `/contact`, `/request-demo`, `/about`, `/blog`, `/integrations`, `/ai-platform`, `/ai-agents`, `/resources`, `/sitemap.xml`, `/robots.txt`, `/register`, `/login`, `/admin/*` (auth-gated) — all measured **200** (or **404** for an invented path) through the edge |
| Secret scan result | no `.env` and no key file in the image (the same class of check as §6.2) |

## 16. Final staging topology

| Service | Container | Image | Host binding | Health |
|---|---|---|---|---|
| edge | `aria864-nginx` | `nginx:1.29-alpine` | `127.0.0.1:9090->80` | healthy |
| web | `aria864-web` | `aria864-web:rc1` | `127.0.0.1:34000->3000` | healthy |
| api | `aria864-api` | **`aria864-api:rc3`** | `127.0.0.1:34001->3001` | healthy |
| database | `aria864-postgres` | `pgvector/pgvector:pg16` | `127.0.0.1:36433->5432` | healthy |
| cache | `aria864-redis` | `redis:7.4` | `127.0.0.1:37379->6379` | healthy |
| broker | `aria864-rabbitmq` | `rabbitmq:3.13-management-alpine` | `127.0.0.1:46672/46673` | healthy |
| object store | `aria864-minio` | `minio/minio:RELEASE.2025-07-23T15-54-02Z` | `127.0.0.1:49000/49001` | healthy |
| mail sink | `aria864-mailpit` | `axllent/mailpit:v1.27` | `127.0.0.1:51025/58025` | healthy |

**Isolation, verified not assumed:** every published port is bound to `127.0.0.1`
(`NON_LOOPBACK_BINDINGS=0` in 8.6.4 and unchanged here), the project name is `aria864`, no production
network or volume is attached, and the two server blocks in the edge are distinguished by `Host`:
`api.aria-erp.com`/`api.localhost` for the API, `localhost`/`*.aria-erp.com` for the web. A request
with `Host: 127.0.0.1` matches neither and takes the default vhost — the measurement artefact that
made `/sitemap.xml` look broken for one probe and is recorded in §19 so it is not repeated.

**Production resources untouched:** the `aria85-*`, `aria-erp-*`, `ariya-dev-*` projects and every
historical image tag are exactly as they were.

## 17. Runtime health verification

| Check | Result |
|---|---|
| All expected services healthy | **8/8** (§16) |
| API readiness through the edge | `/api/v1/ready` **200**, `/api/v1/health` **200** |
| Web through Nginx | 13/13 public routes **200**; `/sitemap.xml` and `/robots.txt` **200** |
| PostgreSQL reachable | yes — migrations, bootstrap, lead rows, audit rows all written and read |
| Redis reachable | yes — the API depends on it at boot (the probe API was pointed at database index `/9` to avoid colliding with the stack's keys) |
| MinIO | reachable (healthy); no Scope A workflow stores an object, so no object round-trip was claimed |
| Non-root execution preserved | `1000:1000` on api and web |
| Security headers on the edge response | `X-Content-Type-Options`, `X-Frame-Options`, `X-XSS-Protection`, `Referrer-Policy`, `Permissions-Policy`, `Content-Security-Policy` → **all PRESENT**, declared once (§25) |
| No unexpected background services | the only non-stack container created this phase is the deliberate NR-4 probe, removed or stopped and listed in §33 |
| Correlation ids | present in responses (`traceId` in the API envelope) |
| Secrets in logs | none: probes print lengths/booleans; the CLI prints `credential: operator_file` |

### 17.1 Re-verification after the copy change (2026-10-31, web on `aria864-web:rc4`)

The same acceptance script as the baseline, run against the redeployed artifact on a **fresh limiter
budget** — the probe waited for `rl:public-lead:ip:<ip>` to expire instead of deleting the key, so no
`429` could be mistaken for a regression:

| Surface | Result |
|---|---|
| 18 paths through the edge | 17 × **200**, and `/this-page-does-not-exist-87` → **404** |
| `/sitemap.xml` | **13** entries, every one **200**, `SITEMAP_MENTIONS_TERMS=False` |
| Security headers | **6/6 PRESENT** |
| `/api/v1/health`, `/api/v1/ready`, `/.well-known/jwks.json` | **200 / 200 / 200** |
| Lead intake | valid **202**, invalid **422**, undeclared field **422**, honeypot **202** — no `429` |
| ROI | valid **200**, invalid currency **422**, caller-supplied price under `VERIFIED_PRICE` **422** |
| Pricing | **503 `PRICING_DISABLED`** — with a payload the DTO accepts (note below) |
| Registration | **403**, and **403** for the `role: SUPER_ADMIN` variant |
| Protected reads without a token | **401 ×3**, plus **401** for an invalid token |
| Containers | **8/8 healthy**; web on `aria864-web:rc4`, api on `rc3`, every published port on `127.0.0.1` |

**A harness flaw this re-run exposed, recorded rather than smoothed over.** `scopea-public.ps1` posts
`{licensedUsers, packageCode}` to `/public/pricing/estimate` **without `currencyCode`**, so the DTO's
validation answers **422** *before* the pricing gate is consulted and the script prints
`PRICING_BODY_HAS_DISABLED_CODE=False`. That line is in the accepted baseline log too — it was never a
product signal — and §23's `503` came from a payload that carries `currencyCode`. The re-check above
uses that payload and gets `503 PRICING_DISABLED` with a body that names no internal host. The script is
deliberately left as it ran (its log is the record of a real run); this note exists so its `422` can
never later be read as "the pricing gate stopped working".

**Reproduce:** `.tmp-87/await-and-reverify.ps1` (waits for the limiter window, then runs
`scopea-public.ps1`; writes `scopea-public-postcopy.log` and preserves the accepted baseline as
`scopea-public-8.7-accepted-baseline.log`), and `.tmp-87/reverify-pricing.ps1`.

## 18. Administrator authentication and authorization — the real journey

The 8.6.4 credential was consumed and its artefact deleted, so the **documented recovery path** was
used; nothing was inserted into a table by hand. Every step is the platform's own:

| Step | Result | Level |
|---|---|---|
| `POST /api/v1/auth/forgot-password {admin864@aria.local}` | **200** | edge |
| Read the six-digit code from the Mailpit sink (`127.0.0.1:58025`) | retrieved (never printed) | staging |
| `POST /api/v1/auth/reset-password {email, code, newPassword}` | **200** | edge |
| `POST /api/v1/auth/login` with the established credential | **200** — access + refresh tokens issued | edge |
| `POST /api/v1/auth/login` with a wrong password | **401** | edge |
| `GET /api/v1/auth/me` with the token | **200** | edge |
| `GET /api/v1/users/directory` with the token | **200** | edge |
| `GET /api/v1/rbac/roles` with the token | **200** | edge |
| `GET /api/v1/rbac/permissions` with the token | **200** | edge |
| `GET /api/v1/auth/me` with a forged `alg: none` token | **401** | edge |
| The same routes **without** a token | **401** | edge |

**The database agrees with the API** (`staging-db`):

```
admin_identity: {"email":"admin864@aria.local","status":"EMPLOYEE","tenantCode":"aria864",
                 "tokenVersion":4,"emailVerified":true}
audit_by_action: {"login":3,"login_failed":2,"password_reset_success":3,
                  "password_reset_requested":3,"admin_bootstrap_completed":1}
```

Four things worth stating plainly:

1. **The bootstrap's audit row exists** (`admin_bootstrap_completed: 1`). 8.6.4's probe reported 0
   rows because it searched `admin.bootstrap%` while the constant is `admin_bootstrap_completed`
   (`admin-bootstrap.constants.ts:126`). That was a wrong probe, not a missing row, and this report
   corrects it.
2. **`login_failed: 2` is the audit trail doing its job** — the wrong-password attempts were recorded
   as failures, not silently swallowed.
3. **`tokenVersion: 4`** reflects the three password resets: each reset is a revocation act, and the
   version increments (the defect 8.6.4's `36376af` fixed was recording the *post*-increment version,
   which logged every subsequent request out).
4. **`hierarchy: 0` for `SUPER_ADMIN`, and permissions resolved from the database** — the
   bootstrapped identity is not privileged by a bypass; it holds `role_permissions` rows.

### 18.1 CHECK 3 — the runtime 403 path, with a real least-privilege account (NR-10 → `VERIFIED`)

**How the principal was obtained — and why it is not a fabricated administrator.** The account was
created by the product itself: `POST /api/v1/users` (gated by `admin.users.create`) after the acting
session was established through the documented recovery path the table above already uses
(forgot-password → Mailpit code → reset-password → login). `CreateUserDto` declares **no** role field
and `UsersService.adminCreate` assigns **no** role, so this route's natural product is a principal
holding **zero** permissions. Nothing was inserted into a table by hand, no role was invented, and no
permission was granted to make a test pass.

Every row below was measured through the edge (`Host: localhost`):

| Request | Principal | Result | Body (measured, not summarised) |
|---|---|---|---|
| `GET /api/v1/rbac/roles` | none | **401** | 78 B, `Invalid or expired token`, `HAS_DATA_FIELD=False` |
| `GET /api/v1/rbac/roles` | forged `alg:none` token | **401** | 78 B |
| `GET /api/v1/rbac/roles` | least-privilege session | **403** | 75 B, `Insufficient permissions`, `HAS_DATA_FIELD=False`, `HAS_ROLES_ARRAY=False` |
| `GET /api/v1/rbac/permissions` | least-privilege session | **403** | 75 B, no data field |
| `GET /api/v1/users/directory/<admin id>` | least-privilege session | **403** | 75 B, no data field |
| `POST /api/v1/users` (**unauthorized mutation attempt**) | least-privilege session | **403** | 75 B, no data field |
| `GET /api/v1/rbac` (the caller's own rights) | least-privilege session | **200** | `OWN_PERMISSION_COUNT=0` |
| `GET /api/v1/rbac/roles` / `/rbac/permissions` / `/rbac` / `/users/directory` | the `SUPER_ADMIN` session | **200 / 200 / 200 / 200** | full payloads |
| `POST /api/v1/auth/login` with a wrong password | — | **401** | — |

**The load-bearing row is the 200.** A principal that is refused every protected read would also be
refused by a dead or malformed token, so a 403 alone cannot distinguish "not allowed" from "not
authenticated". The same session is **accepted** on the route that reports its own rights, and that
route reports **0 permissions** — the refusal is an authorization decision about a genuinely
rightless identity. That is the 401/403 distinction this section previously had only in source.

**The database agrees** (`staging-db`, `core_db`):

```
User rows                       = 2       (the bootstrapped admin + the created principal)
created principal               = status EMPLOYEE, tenantId aria864
UserRole rows for it            = 0       -> effective permissions (UserRole x RolePermission) = 0
rows from the blocked mutation  = 0       (email LIKE 'unauthorized-mutation-%')
```

Two properties worth naming: the refused `POST /users` left **no row** — the denial is enforced
before any write, so "403" is not a response decoration; and the created account was still scoped to
the acting tenant (`aria864`), so least privilege did not come from tenant confusion.

**Tenant isolation — stated with its boundary, not folded into a pass.** The deployment holds exactly
**one** tenant (`SELECT count(*) FROM "Tenant"` = 1), so a cross-tenant *row-level* denial cannot be
exercised here at all; it remains `NOT_VERIFIED` on the same grounds 8.6.3 recorded, and the denials
above are intra-tenant authorization denials. The cross-tenant test needs a second tenant with data,
which this release does not create — a coverage boundary, not a result.

**NR-10 → `VERIFIED`** (runtime 403 from a real session). **Reproduce:** `.tmp-87/final-403.ps1`,
log `.tmp-87/final-403.log`, database cross-check `.tmp-87/db-403-verify.sql`.

## 19. Public website functional acceptance

All requests carry `Host: localhost` through the staging edge (`127.0.0.1:9090`).

| Page / asset | HTTP | Notes |
|---|---|---|
| `/` | **200** | 46 189 bytes of served HTML; `dir="rtl"`, `lang="fa"`, `Vazirmatn` present |
| `/product` | **200** | platform themes: connected enterprise layer, operational automation, AI on data, governance by design, AI-led productivity; cards for AI platform, AI agents, architecture & security |
| `/architecture` | **200** | integration/security architecture copy |
| `/pricing` | **200** | presents the commercial-proposal path, not numbers |
| `/roi` | **200** | ROI estimator |
| `/contact` | **200** | contact form |
| `/request-demo` | **200** | demo request form |
| `/about`, `/blog`, `/integrations`, `/ai-platform`, `/ai-agents`, `/resources` | **200** | navigation surface |
| `/sitemap.xml` | **200** | **13 entries, every one 200**; no `terms`/`privacy` entry (`SITEMAP_MENTIONS_TERMS=False`) |
| `/robots.txt` | **200** | |
| `/register`, `/login` | **200** | registration refuses server-side (§22) |
| `/this-page-does-not-exist-87` | **404** | error behaviour correct |

**Navigation and content agreement:** the sitemap's 13 URLs were each requested and each answered
200, so the sitemap advertises only pages that exist.

**F-87-02 (Medium, content completeness — recorded, not smoothed over).** The release brief lists the
module families Scope A must describe: HR, CRM, finance, accounting, inventory, procurement,
projects, workflow, documents, correspondence. Measured over `apps/web/src/app/(marketing)`:

| Family | Present in the public copy? |
|---|---|
| CRM | **yes** (4 files) |
| sales, finance, accounting | **yes** (2 files each) |
| inventory | **yes** |
| procurement | **yes** |
| projects | **yes** |
| workflow | **yes** (4 files) |
| documents | **yes** (as *اسناد*) |
| dashboards, reporting | **yes** |
| **HR / people management** | **NO** — `منابع انسانی`, `پرسنل`, `کارگزینی`, `پرسنلی`, `استخدام`, `مرخصی` all return **0 files** (`حقوق و دستمزد` appears once) |
| **correspondence / registry** | **NO** — `مکاتبات`, `دبیرخانه` return **0 files** |

**Original decision (kept for the record): `RELEASE_RESTRICTION` → `POST_RELEASE_BACKLOG`,
owner content/product** — a copy gap, not a functional or security one: the site did **not** make a
false claim, the platform was presented broadly rather than as an HR-only product, and no essential
Scope A workflow depended on it. The narrow correction was specified as "two additions to `/product`".

### 19.1 CHECK 2 — the two families are now named (`F-87-02` closed; `R-1`, `C-2` retired)

**What changed.** One section added to `apps/web/src/app/(marketing)/product/page.tsx`: a
«خانواده‌های ماژول» block that names **منابع انسانی** and **مکاتبات و دبیرخانه** with one line each,
and lists the remaining families as labels. It is the correction §19 specified and nothing more — no
new capability claim, no price, no date, no roadmap.

**Why the sentences cannot outrun the software.** Every phrase was written from routes that exist:
HR's line follows `admin/hr/employees`, `organization`, `positions`, `attendance`, `leave`, `missions`;
correspondence's follows `admin/correspondence/new`, `drafts`, `sent`, `archive`, `search`. The other
families were listed as names only, precisely so the edit could not quietly enlarge any claim the site
already made.

**Measured before and after, each with a positive control.** Both measurements use the same explicit
byte-level UTF-8 decode and the same control term `پلتفرم`, which was already on the page before the
change — a control that reads 0 invalidates the run:

| Artifact | `پلتفرم` (control) | منابع انسانی | پرسنلی | مرخصی | مکاتبات | دبیرخانه |
|---|---|---|---|---|---|---|
| `aria864-web:rc1` — **pre-change**, booted on a spare loopback port (`127.0.0.1:34099`) purely for this comparison | 40 | **0** | **0** | **0** | **0** | **0** |
| `aria864-web:rc4` — **post-change**, served through the staging edge (`:9090`, `Host: localhost`) | 40 | **3** | **2** | **2** | **5** | **3** |

Source tree, same probe: `apps/web/src/app/(marketing)` returned **0 files** for all six family terms
before the change and **1 file** after. The page is still `dir="rtl"`, `lang="fa"`, Vazirmatn, 200.

**The probe was wrong twice before it was right — and a control caught both, not luck.** This belongs
in the report because one of the two errors had already produced a number:

1. The first term set transposed two code points, so `دستمزد` was searched as `دستمـدز` and read 0 on a
   word §19 itself records as present. Fixed; that term then read 1/1, which is how §19's original
   claim was reproduced before being relied on.
2. The first *served* measurement read the HTML without an explicit encoding, letting PowerShell 5.1
   decode a UTF-8 body as ANSI — every Persian term read 0 while the byte count had grown by the size
   of the new section. The control term read **0 in that same run**, which is the only reason the
   reading was not mistaken for "the copy is not served".

Consequence for the record: **those earlier zeros were an artifact of my measurement, not a product
finding.** The pre-change zero row above is a *re-measurement* of the old artifact with the corrected
decoder; without that step, the table would be comparing a good measurement against a broken one.

**Deployment of the correction, and its rollback.** `aria864-web:rc4` — **`sha256:192069f7237ecf85…c06d8e`**
— was built from the committed tree with the staging build args, and the staging `web` service was
moved to it with `docker compose -p aria864 -f docker-compose.yml -f .tmp-864/compose.override.yml -f
.tmp-87/compose.override.yml -f .tmp-87/compose.web-rc4.yml up -d --no-build --no-deps web`. Only the
web container was recreated (every other container's uptime is unchanged in §17.1); `aria864-web:rc1`
and `rc3` are untouched, so rollback is deleting one overlay file and re-running the same command. The
API suite was deliberately run **after** the build, so C-5's "quiet machine" precondition held.

Two details of that build are stated rather than hidden, because both are the kind of thing a later
reader would otherwise have to guess:

1. **The image was built twice, and the first one is kept.** The first `rc4` was produced while the
   source still carried a longer comment block and a multi-line attribute list; `prettier --write`
   later normalised that file — and, as measured, also rewrote 30+ **pre-existing** lines that were
   already non-conformant at `HEAD` (the file is not prettier-clean on the release commit either:
   `HEAD` 6 631 characters vs prettier's 7 128). Reformatting unrelated lines inside a release-hygiene
   commit is churn, so the formatting was **reverted** and only the addition re-applied: the diff is
   **60 insertions, 0 deletions**, and `prettier(HEAD)` vs `prettier(mine)` differs by exactly the added
   block (64 lines) — i.e. the addition is formatter-clean and it moved nothing else. The first image
   is preserved as **`aria864-web:rc4-preformat`** (`sha256:2d8ab89d4082…`) and the deployed `rc4` is
   the rebuild from the **committed** source.
2. **The keyword probe was re-run against the rebuilt image and returned identical counts** (control
   40; منابع انسانی 3, پرسنلی 2, مرخصی 2, مکاتبات 5, دبیرخانه 3; 49 548 bytes), which is also a
   repeatability check on the measurement itself rather than on the page.

**A measurement artefact worth preserving:** an early probe of `/sitemap.xml` returned 404 while the
web container returned 200 for the same path. The cause was the `Host` header (§16), not the product.
The finding was withdrawn **after** the cause was measured.

## 20. Lead intake — the Scope A blocker, and what is verified after the fix

**F-87-01 (High — Scope A blocker), found by acceptance and fixed in the deployment.**

```
before: LEAD_VALID_HTTP=503 {"code":"LEAD_INTAKE_NOT_CONFIGURED",
         "message":"Public lead intake is not configured (PUBLIC_LEAD_TENANT_CODE is unset)."}
measured cause: docker inspect aria864-api -> the variable is PRESENT, VALUE_LENGTH=0
after:  LEAD_VALID_HTTP=202  +  a stored row
```

The service reads `PUBLIC_LEAD_TENANT_CODE` **before touching any table** and refuses with a
machine-readable code — correct fail-closed behaviour. The defect was in the *deployment*: the
variable existed but was empty, so every public form on the commercial site answered 503. No unit
test, lint gate, type-check or image build could see this; only acceptance could.

**Fix:** `.tmp-87/compose.override.yml` sets `PUBLIC_LEAD_TENANT_CODE: aria864` (the tenant the
bootstrap created), applied with the controlled procedure (`docker compose … up -d --no-build api`):
volumes and other services untouched, and the existing `AI_CONFIG_ENCRYPTION_KEY` reused so no stored
value becomes undecryptable.

| Check | Result | Level |
|---|---|---|
| Valid submission | **202** | edge |
| Persistence | `accepted_lead_rows=1`, `total_lead_rows=1` | staging-db |
| Tenant association | `lead_tenant_match=true` (joined to `Tenant.code = 'aria864'`) | staging-db |
| Fields kept | `lead_status=new`, `lead_has_modules=true` | staging-db |
| Invalid input | **422** | edge |
| Undeclared field injection (`tenantId` in the body) | **422** — the public caller cannot name a tenant | edge |
| Honeypot filled | **202** with `honeypot_rows=0` — the bot learns nothing, nothing is stored | edge + staging-db |
| Rejected submissions create no rows | `refused_503_lead_rows=0`, `honeypot_pass1_rows=0`, invalid probes `0` | staging-db |
| Rate limiting | **429 `TooManyRequests`**, observed repeatedly; the limiter is global rather than declared on this controller | edge |
| Duplicate handling inside the dedupe window | **VERIFIED at runtime** — the repeat submission returned the **first** submission's reference id with `deduplicated=true`, and the database holds exactly one row per identity (§20.1) | edge + staging-db |
| Internal configuration exposure | none: the 503 body names the variable, never a value or an internal host | edge |

**Two harness errors of this phase are recorded beside the blocker** so the 422s are not later
mistaken for product failures: an over-narrow `RegisterDto` assumption (`acceptTerms` does not exist,
and sending it is a 422 rather than a "registration restricted" verdict), and a reduced ROI body.
Both are fixed in the scripts in §33.

### 20.1 CHECK 3 — duplicate handling inside the dedupe window (`R-7` → measured)

The earlier attempts failed for a reason that is itself evidence: the public-lead limiter allows **5
requests per 3600 s** keyed by client IP (`rl:public-lead:ip:<ip>`), and the acceptance probes had
already spent that budget. The window has since expired, a fresh budget was available, and the probe
spent it exactly — six requests, every one of them accounted for:

| # | Request | HTTP | Body / effect | Why it matters |
|---|---|---|---|---|
| R1 | invalid body | **422** | `VALIDATION_FAILED` | validation still fails closed ahead of the dedupe path |
| R2 | honeypot field filled | **202** | `stored=false` | the bot learns nothing and nothing is written |
| R3 | lead A, valid | **202** | `deduplicated=false`, reference `9c50e3f3-ca37-42ec-89ec-bc0206fb4149` | first submission creates the row |
| R4 | **lead A again**, seconds later | **202** | `deduplicated=true`, reference **`9c50e3f3-ca37-42ec-89ec-bc0206fb4149`** | **the same identity comes back** — the window matched the existing row |
| R5 | lead B, different email | **202** | `deduplicated=false` | the window is per-identity, not a global lock |
| R6 | one request over budget | **429** | `TooManyRequests` | the limiter's sixth request is refused, as designed |

Database (`staging-db`, `core_db`, `db-lead-verify.sql`):

```
COUNT_PER_EMAIL  scopea-dup-...@aria-acceptance.test    = 1
COUNT_PER_EMAIL  scopea-other-...@aria-acceptance.test  = 1
HONEYPOT_ROWS                                           = 0
row for a lead never sent                               = 0
every lead's tenant code                                = aria864   (tenant_match = true)
Lead total                                              = 3  (one pre-existing + A + B)
```

**The load-bearing measurement is the reference equality, not the row count.** "No second row" is also
what a silent write failure produces, so the count alone cannot distinguish dedupe from breakage. R4's
response **carries R3's reference id**: the repeat was answered *with the first submission's identity*,
which only a path that found the existing row can produce. `R-7` is measured; `C-3` is closed.

**Reproduce:** `.tmp-87/final-duplicate.ps1` (log `final-duplicate.log`, bodies `dup-r1..r6.json`),
then `docker exec -i aria864-postgres psql -U aria_user -d core_db -f -` on `.tmp-87/db-lead-verify.sql`.

## 21. ROI estimator

| Check | Result | Level |
|---|---|---|
| Valid request (complete body: currency, 3-year horizon, organisation, one labour process, `CUSTOMER_ESTIMATE` cost) | **200**, envelope `{success, data, meta, timestamp, traceId}` | edge |
| Invalid currency (`US`) | **422** — `currencyCode must be a three-letter currency code` | edge |
| Caller states a price while claiming `VERIFIED_PRICE` | **422** — a caller cannot overwrite an authoritative price | edge |
| Sensitive input | the contract declares **no** name, email, telephone, tenant or catalogue field (`roi-estimate.dto.ts`), so there is no personal data collected and no ROI row to leak | source |
| Fabricated savings | none: the result is computed from the caller's own stated figures and labelled as such; the contract has no discount, tax or conversion field | source + edge |
| Behaviour when pricing is unavailable | the estimator never consults a price list while public pricing is off, and works without it | edge |
| Reduced body | **422** on the release candidate — a validation boundary, recorded rather than smoothed over | edge |

**ROI is `VERIFIED` at the edge with the complete contract body**, and its "safe when pricing is
unavailable" property is verified by the estimator not reading a price list at all while pricing is
disabled.

## 22. Registration restrictions — enforced by the server

| Check | Result | Level |
|---|---|---|
| `POST /api/v1/auth/register` with a valid-shaped body | **403** — `"Self-registration is disabled: an account needs a tenant membership, and no invitation flow is configured."` | edge |
| The same call carrying `role: "SUPER_ADMIN"` | **403** — identical refusal | edge |
| `/register` page | renders **200** and does not promise a working sign-up | edge |
| Unpublished Terms/Privacy linked? | **No** — the sitemap contains no such entry and no such route exists | edge |
| Quality of the refusal | it explains the reason (tenant membership + no invitation flow) instead of a bare denial | edge |

**No API path allows a public `SUPER_ADMIN`** — the exact check the brief requires, measured from the
public side rather than asserted.

## 23. Pricing restrictions — `503`, from the server

```
POST /api/v1/public/pricing/estimate {currencyCode:'USD', packageCode:'core', licensedUsers:50}
-> 503 {"code":"PRICING_DISABLED",
        "message":"Public numerical pricing is switched off on this deployment;
                   a commercial proposal can be requested instead."}
```

| Check | Result | Level |
|---|---|---|
| Public estimate route | **503 `PRICING_DISABLED`**, re-measured on the release candidate | edge |
| Where the decision is made | inside the service, `PUBLIC_PRICING_ENABLED` read **before any database access** (`pricing-constants.ts:66`, `pricing-estimate.service.ts:82`) | source |
| Is `PUBLIC_PRICING_ENABLED` set in staging? | **No** — no `PRICING` variable exists in the container environment, so the default (off) applies | docker |
| Test-only catalogue visible publicly? | **No** — no public catalogue route exists, and the request cannot name one: `packageCode` is a selection, the price list is server configuration | source + edge |
| Is the restriction a hidden button? | **No** — enforcing it in the browser would not be enforcement | §2 |
| Documented for operators? | yes — `.env.example` carries `PUBLIC_PRICING_ENABLED=false` | source |

**R-2 (business) remains `BLOCKED_EXTERNAL_APPROVAL`:** publishing numbers requires an approved price
list. Until then `503` is the *expected* behaviour, and the website still works as a product
presentation and lead generator — which is precisely why Scope A does not wait for it.

## 24. Persian RTL, typography and responsive layout

Measured on the **built Web image** through the staging edge — not on a local development server:

| Check | Result |
|---|---|
| Document direction | `dir="rtl"` present in the served HTML |
| Language | `lang="fa"` present |
| Typography | `Vazirmatn` referenced in the served HTML; the font assets are part of the image |
| Viewport meta | present — a mobile layout is a first-class target, not an afterthought |
| Responsive breakpoints | `sm:` / `md:` / `lg:` utility classes present in the served markup |
| Header, navigation, footer, forms, cards, tables, buttons | served by the same built bundle that answered 13/13 routes with 200 (§19) |
| Mobile menu | present in the navigation component; **not exercised in a browser** — see below |
| Overflow and clipping | **not measured** — no browser rendering was performed |
| Served page size | `/` = 46 189 bytes, `/product` = 49 197 bytes of HTML |

**Boundary, stated plainly:** RTL, language, font and responsive classes were verified **in the served
artifact**. No headless browser ran, so pixel-level layout, per-breakpoint overflow and the mobile
menu's interaction are `NOT_VERIFIED` in this phase. That is a deliberate scope choice for a release
gate whose blocking risks were security and lead capture; the standing browser-level evidence is 8.5,
and the check stays on the backlog (§32 R-4).

## 25. Security and secret verification

| Check | Result | Level |
|---|---|---|
| Security headers at the edge | all six present and declared once: `X-Content-Type-Options`, `X-Frame-Options`, `X-XSS-Protection`, `Referrer-Policy`, `Permissions-Policy`, `Content-Security-Policy` | edge |
| CORS ownership | the application owns CORS (`strict` allow-list); the edge adds no `Access-Control-Allow-Origin` | source |
| Non-root execution | `1000:1000` on api and web | docker |
| Secret material inside the images | **none** — `find / -xdev` for `.env` and the four key-material file names returns nothing (§6.2) | docker |
| Loaded environment | validation requires the deployment to supply secrets (`JWT_SECRET`, `CORS_ORIGIN`, `AI_CONFIG_ENCRYPTION_KEY ≥ 32`, `CORE_DATABASE_URL`); a probe container that omitted them **refused to boot**, which is the behaviour being verified | docker |
| Token forgery | `alg: none` → **401**; no token → **401**; invalid token → **401** | edge |
| Public lead form cannot name a tenant | **422** on an injected `tenantId` | edge |
| Internal error disclosure | the 503 and 403 bodies name variables and reasons, never hosts, credentials or stack traces | edge |
| Secrets in this phase's logs | none: probes print lengths, code points and booleans; the bootstrap CLI prints `credential: operator_file`; no password, token, code or key appears in any log in §33 | — |
| Secret scanning tooling | **now runs**: `gitleaks v8.28.0` (8.6.4), with results re-derived in §6 — 196 findings, classified, and reduced to "real key material that never reached the branch, the image or the remote" | docker + git |
| Image-layer secret scan (8.6.4's open gap) | **closed for the API image** by the targeted `find` in §6.2 | docker |

## 26. Database installation and migration status

| Check | Result | Level |
|---|---|---|
| Fresh install path | an **empty** database was created in the staging cluster (for the NR-4 proof) and, earlier, `core_db` was migrated from empty | staging-db |
| Migrations applied from inside the image | `node /app/node_modules/prisma/build/index.js migrate deploy --schema=prisma/core/schema.prisma` → exit 0 | docker |
| Migration history consistency | `migrate deploy` reports an in-sync chain; no manual SQL was used to create schema | docker |
| Bootstrap provisioning replayed by the CLI | `79`-style replay of migration-declared grants/memberships, ending with `verified permissions: 75` | docker |
| Identity written | `User`, `UserRole` (`SUPER_ADMIN`, `hierarchy 0`), `Tenant` (`aria864`), `RolePermission` 166, `Permission` 75 | staging-db |
| Data preservation | not applicable — no existing data was migrated (NR-2, §10) | — |
| Undocumented manual SQL | **none**: schema came from the committed chains, grants from the migrations' own SQL | source + docker |
| Scope A tables verified | `User`, `UserRole`, `Role`, `RolePermission`, `Permission`, `Tenant`, `Lead`, `AuditLog` — all read and written during acceptance | staging-db |

## 27. Operational readiness

| Area | Result |
|---|---|
| Container restart behaviour | the api container was deliberately recreated twice this phase (`apply-lead-config`, then the rc3 switch) and returned to `healthy` within seconds, with `READY_EDGE=200` afterwards |
| Health checks | every stack service reports `healthy`; `/api/v1/health` and `/api/v1/ready` answer 200 at the edge |
| Structured logs and correlation ids | the API envelope carries `traceId`; the application logs are the platform's own — **no new observability stack was introduced for this phase** |
| Database connectivity | verified by stateful acceptance (§11) |
| Redis connectivity | required at boot (an unreachable Redis fails startup) |
| MinIO | healthy; no Scope A workflow stores objects |
| Storage permissions | containers run as `1000:1000`; the probe API wrote nothing outside its own database |
| Disk and temporary directory | the phase created and then removed a probe database and a probe container; the only growth is evidence in `.tmp-87/` |
| Safe error handling | fail-closed refusals measured: `503 LEAD_INTAKE_NOT_CONFIGURED`, `503 PRICING_DISABLED`, `403` registration, `401` auth, `422` validation, `429` throttling |
| Unexpected background services | none left behind: the probe API container is listed in §33 and is stopped/removed at closure |
| Operational owner | the deployment (devops) for configuration, the API team for code, the product team for content (§32) |

## 28. Rollback and recovery plan

| Scenario | Rollback |
|---|---|
| The release candidate misbehaves in staging | point the `api` service back at `aria864-api:rc2` in `.tmp-87/compose.override.yml` (one line) and `docker compose … up -d --no-build api` — the previous image is untouched and still present |
| The web artifact misbehaves | the container already runs `aria864-web:rc1`; no change to revert |
| A bad lead configuration | remove `PUBLIC_LEAD_TENANT_CODE` (or set the correct tenant) and recreate api; the failure mode is a fail-closed 503, never a wrong-tenant row |
| A bad migration | Schema changes were applied to **fresh** databases only; for a future in-place upgrade the recovery procedure is a restore from the pre-upgrade backup, which is a production-checklist precondition (§29) |
| Production rollback (not executed) | keep the previous API/Web image digests pinned; the manifest (§13) is what makes a rollback to *exactly* the previous artifacts possible |
| Credential recovery | the platform's own `forgot-password` → `reset-password` path, exercised three times this phase (§18). The first-administrator path is `operator_file` or `reset_required` (§8) |

**Recovery was exercised, not just documented:** the administrator credential was re-established
three times through the supported flow, and the API container was recreated twice under the
controlled procedure without losing a volume or a database.

## 29. Production deployment checklist — PREPARED, NOT EXECUTED

> **Production deployment requires explicit authorization. Nothing below was run.**

| # | Item | Value / requirement | State |
|---|---|---|---|
| 1 | Approval | named approver + change window; **this report does not authorize production** | **REQUIRED** |
| 2 | Source commit | `7eb98d7` (`ui-redesign`) | pinned |
| 3 | API image | `aria864-api:rc3` — `sha256:60211139da64…d39175` | pinned |
| 4 | Web image | `aria864-web:rc1` — `sha256:6223dc36…18ab5f` | pinned |
| 5 | Database backup | full backup + verified restore before any schema step (a precondition for any future in-place upgrade) | **REQUIRED** |
| 6 | Migration plan | fresh database: `prisma migrate deploy` from inside the image over `apps/api/prisma/*/migrations`; **in-place upgrade is not approved** (§10) | documented |
| 7 | Environment variables | `CORE_DATABASE_URL`; `JWT_SECRET`, `JWT_REFRESH_SECRET`, `JWT_SIGNING_KEYS`, `JWT_ACTIVE_KEY_ID`; `CORS_ORIGIN` (explicit origin — the API **refuses to boot** without it); `AI_CONFIG_ENCRYPTION_KEY` (≥ 32); `REDIS_URL`; `SMTP_*`; **`PUBLIC_LEAD_TENANT_CODE`** (the tenant lead rows must belong to — omitting it makes every form answer 503, §20); **leave `PUBLIC_PRICING_ENABLED` unset/false** | documented |
| 8 | Post-deploy smoke test (**hard gate**) | `POST /api/v1/public/leads` → **202** + a row; `/api/v1/ready` 200; `/pricing` 200; pricing estimate → **503 `PRICING_DISABLED`**; register → **403**; `/sitemap.xml` → 200 with 13 entries | **REQUIRED** — F-87-01's class of defect is invisible to every build |
| 9 | Secret rotation status | purge the workstation checkpoint refs and delete the ignored key files (**approval pending**); **no production credential rotation is required** (§7) | **PENDING APPROVAL** |
| 10 | DNS and TLS prerequisites | `aria-erp.com`, `*.aria-erp.com`, `api.aria-erp.com`; terminate TLS at the edge or a load balancer and keep HSTS on the HTTPS listener | **REQUIRED** |
| 11 | Reverse proxy configuration | `infrastructure/nginx/conf.d/{frontend,api}.conf` + `snippets/security-headers.conf`; server blocks separated by `server_name`; the four website handlers (`/api/contact`, `/api/book-demo`, `/api/roi`, `/api/subscribe`) need their exact-match locations | documented |
| 12 | Health checks | `/api/v1/health`, `/api/v1/ready`, container healthchecks | verified in staging |
| 13 | Rollback plan | repin the previous digests and `up -d --no-build` (§28) | documented |
| 14 | Recovery procedure | database restore from item 5; administrator recovery via the platform's own reset flow | documented |
| 15 | Operational owner | deployment owner signs 1, 5, 7–10; API owner signs 2–4, 6, 12–13; product owner signs §32 R-1 | **REQUIRED** |
| 16 | Database identity check | `ADMIN_BOOTSTRAP_ALLOWED_HOSTS`/`_DBS` must name the production host and database — there is no default | **REQUIRED** |
| 17 | First administrator | bootstrap with `ADMIN_BOOTSTRAP_PASSWORD_FILE` (**now verified working**, §8) or the `reset_required` flow; the development seed password is refused by design | **REQUIRED** |
| 18 | Must NOT be copied from staging | staging `secrets/JWT_*`, MinIO keys, staging hostnames, staging tenant code | **REQUIRED** |

## 30. Inherited finding register — nothing silently removed

| ID | Finding | Severity | Origin | Status now | Evidence |
|---|---|---|---|---|---|
| CG-1 | authenticated runtime acceptance | — | 8.6.4 | **CLOSED** | login + protected reads + 401s, §18 |
| CG-2 | networked image build + isolated boot | — | 8.6.4 | **CLOSED and extended** | `rc3` built, staging runs it, §13–§16 |
| CG-4.1 / NR-4 | `operator_file` credential | High | 8.6.3 | **FIXED + VERIFIED** | §8 |
| CG-4.2 | leaked key material in local Git objects + ignored files | High | 8.6.4 | **RELEASE_RESTRICTED; PURGE PENDING OWNER APPROVAL** — disposition re-measured by content at the second closure, now a four-decision manifest (§35.3, §35.5) | §6, §7, §7.1, §35.3, §35.5 |
| CG-4.3 / NR-2 | upgrade path | Low | 8.6.4 | **DEFERRED**, restriction stated | §10 |
| CG-4.4 / NR-6 | DB integration inventory | — | 8.6.4 | **Scope A subset VERIFIED**, rest backlog | §11 |
| CG-4.5 / NR-7 | commercial document E2E | — | 8.6.4 | **DEFERRED_TO_SCOPE_B** | §12 |
| CG-4.6 | API full suite | — | 8.6.4 | **CLOSED at the second closure** — the stale expectation was corrected and the suite re-run green: 0 failed, 360 passed suites, 5,575 of 5,588 tests (§35.2) | §9.1, §35.2 |
| CG-4.7 / R-2 / C-2 | pricing + legal/business approvals | — | 8.6 | **BLOCKED_EXTERNAL_APPROVAL** | §23, §32 |
| NR-3 | no staging stack existed | — | 8.6.3 | **CLOSED** | the `aria864` stack, §16 |
| NR-5 | XLSX timeout under load | Low | 8.6.3 | **VERIFIED_INFRASTRUCTURE_LIMITATION** | §9 |
| NR-8 | protected read returned 401 | High | 8.6.3 | **CLOSED** | fixed by `36376af`; re-verified §18 |
| NR-9 | 8.6.3 finding | — | 8.6.3 | unchanged | 8.6.4 |
| NR-10 | permission denial (403) at runtime | Low | 8.6.4 | **VERIFIED** — measured from a real least-privilege session; cross-tenant row-level denial still `NOT_VERIFIED` (one tenant exists) | §18.1 |
| **F-87-01** | public lead intake answered 503 | **High** | **this phase** | **FIXED + VERIFIED** | §20 |
| **F-87-02** | HR and correspondence modules not named in the public copy | Medium | **this phase** | **CLOSED** — both families named on `/product`; measured through the edge, with the pre-change artifact re-measured as the control | §19.1 |
| **F-87-03** | `auth.service.spec.ts` expected the revocation event to carry the **post**-increment version — the behaviour `36376af` deliberately reversed — leaving one deterministic red test on the release branch | Medium (QA gate, not runtime) | **this session** | **CLOSED at the second closure** — the expectation now asserts the highest **dead** version (`ver: 7` for a row taken to 8) and enforces it through the deny-set's own `apply()`; the product behaviour was correct and documented all along, and no product file changed (§35.1) | §9.1, §35.1 |
| — | `/sitemap.xml` 404 through the edge | — | this phase | **WITHDRAWN** — `Host`-header artefact, cause measured before withdrawal | §16, §19 |
| — | bootstrap audit row "missing" | — | this phase | **WITHDRAWN** — probe pattern error; the row exists | §18 |

## 31. Final acceptance matrix

| Scope A capability | Status | Level |
|---|---|---|
| Homepage, product, architecture, navigation, sitemap, robots | **VERIFIED** | edge |
| Module descriptions as a broad platform | **VERIFIED for 11 of 11 families** — HR and correspondence named on `/product` (F-87-02 closed, §19.1) | source + edge |
| Public lead intake (capture, persistence, tenant, honeypot, throttling, rejection, **duplicate handling**) | **VERIFIED** — including dedupe inside the window (§20.1) | edge + staging-db |
| ROI estimator | **VERIFIED** | edge |
| Registration restricted (incl. no public `SUPER_ADMIN`) | **VERIFIED** | edge |
| Pricing disabled | **VERIFIED** | edge |
| Persian RTL, typography, responsive classes | **VERIFIED in the artifact**; browser-level layout `NOT_VERIFIED` | edge |
| Administrator authentication, protected reads, audit trail | **VERIFIED** | edge + staging-db |
| Permission denial (403) | **VERIFIED** — 403 from a real least-privilege session, with 200/401 as controls; unauthorized mutation wrote no row | edge + staging-db |
| RBAC + tenant context | **VERIFIED**; a cross-tenant row-level test remains `NOT_VERIFIED` — the deployment holds one tenant (§18.1) | staging-db |
| API regression suite | **PASS** — 5,588 tests: 5,575 passed, 13 skipped, **0 failed** (focused set 284/284 too) | source + measured log, §35.2 |
| API image built from the release commit | **VERIFIED** | docker |
| Web image reproducibility | **PARTIALLY VERIFIED** (builds from this tree; a Next.js digest is not byte-stable) | docker |
| Staging healthy, isolated, running the release candidate | **VERIFIED** | docker |
| Secret exposure bounded and classified | **VERIFIED bounded**; the local purge is **PENDING APPROVAL** | git + docker |
| Production checklist | **PREPARED, not executed** | — |
| Scope B (pricing catalogue, documents, transactions) | **DEFERRED_TO_SCOPE_B** — implemented behind authentication, outside the released boundary | source |

## 32. Remaining release restrictions

| ID | Restriction | How it is enforced | Owner | Exit condition |
|---|---|---|---|---|
| **R-1** | ~~Public copy does not name the HR or correspondence module families~~ (F-87-02) | **CLOSED** — both families named on `/product` (§19.1) | product/content | **met**: the keyword probe returns hits for both, through the edge, against a measured zero baseline |
| **R-2** | Public numeric pricing stays disabled | `PUBLIC_PRICING_ENABLED` gate read before any DB access → `503 PRICING_DISABLED` | business | an approved price list; then the gate is switched and the route re-tested |
| **R-3** | Public registration stays disabled | `AuthService.register` → `403` with a reason | business | an approved invitation/tenant-membership flow |
| **R-4** | Browser-level responsive/mobile verification outstanding | none needed — it is a verification gap, not a product restriction | QA | a headless-browser pass over the built image |
| **R-5** | Commercial-document workflows unavailable | Scope B; no public claim | product | Scope B acceptance |
| **R-6** | Newsletter subscription path not exercised end to end (`leadSource: website:newsletter`) | contract present; no public claim beyond the form | product | one runtime check when the newsletter surface is enabled |
| **R-7** | ~~Duplicate handling inside the lead dedupe window not measured at runtime~~ | **CLOSED** — the repeat submission returned the original reference id with `deduplicated=true` (§20.1) | API | **met**: exactly one row per identity in `staging-db` |
| **R-8** | Terms/Privacy content unpublished | no route, no sitemap entry | legal | approved text |
| **R-9** | In-place database upgrade not approved | fresh-database installs only | ops | a tested upgrade path (§10) |
| **R-10** | Workstation key-material purge pending owner approval (CG-4.2) | the material is not active, not on any branch, not in the images, not on `origin`; the reachability path is now exactly **12 checkpoint refs of 111**, itemised as decisions A–D in §35.5 | operator | the approved subset of §35.5 executed, then the scanner re-run |
| **R-11** | ~~One deterministic red test on the release branch (`auth.service.spec.ts`, **F-87-03**)~~ | **CLOSED** — the expectation asserts the highest dead version and the value is enforced through the deny-set's `apply()`; no product file changed | engineering | **met**: focused set 284/284, full suite **0 failed** on unchanged suite/test totals (§35.2) |

**None of these restrictions relies on a report telling users to avoid a working endpoint.** Each is
either server-enforced (R-2, R-3), structurally absent (R-5, R-8), a verification gap that does not
change behaviour (R-4, R-6, R-9, R-10), or a closed item kept for the audit trail (R-1, R-7, **R-11** —
whose red test was corrected at the second closure, §35.1).

## 33. Evidence paths and reproduction commands

Evidence lives in `E:\Ariya-Dev\.tmp-87\` (ignored by Git), plus the committed fix and this report.

| Evidence file | What it proves |
|---|---|
| `commit-msg.txt` | the exact message of `7eb98d7` |
| `nr4-unit-tests.log` / `.err` | the bootstrap suite exit 0, including the six new contract tests |
| `probe-credential.js`, `run-probe-credential.ps1` | the value-free credential probe (lengths and code points only) |
| `probe-pw-winps.txt` / `probe-pw-noBom.txt` | BOM file (`EF BB BF 50`) vs BOM-free file (`50 72 6F 62`) |
| `nr4-e2e.ps1` / `.log` | probe database → migrations from inside the image → bootstrap exit 0 → verified permissions 75 |
| `nr4-login-proof.ps1` / `.log` | **the login proof**: 200 with the bootstrapped credential, 401 for a wrong password, `/auth/me`, `/users/directory`, `/rbac/roles` all 200 |
| `probe-api-entry-lf.sh`; `probe-api-logs.txt`, `pl*.out/err` | the LF entry script, and the three probe boot failures with their exact causes |
| `rc3-build.log`, `rc3-retry.log`, `rc3-api-build*.out/.err` | the DNS outage, five attempts, the successful build, the web recheck |
| `lead-config.log` | the controlled api recreation that fixed F-87-01; `PUBLIC_LEAD_TENANT_CODE_NOW=aria864` |
| `scopea-public.log` | 18 pages, the sitemap walk, security headers, lead/ROI/pricing/registration probes |
| `lead-recheck.log`, `lead-check.sql`, `lead-duplicate*.log`, `refused-check.sql` | the database side of lead intake, rejection and throttling |
| `admin-acceptance.log` | the administrator's journey — and the absence of any code, password or token value |
| `rc3-reacceptance.log`, `rc3-roi-lead.log`, `rc3-lead-late.log` | the same checks re-measured **on the release candidate** |
| `page-copy-probe.ps1`, `page-*.html`, `sitemap.xml`, `jwks_probe.json` | the served artefacts behind the RTL and module-family checks |
| `inspect-keyset.js` | the campaign keyset's public identifiers (`kid`; no key material) |
| `classify-secrets.ps1`, `classify-history-secrets.ps1` | the structural classification of the scanner findings |
| `runtime-evidence.sql`, `probe-admin-row2.sql`, `probe-audit.sql` | database evidence, each stripping `passwordHash` inside the database |
| `compose.override.yml` | the Scope A override (tenant code, `image: aria864-api:rc3`) |
| `final-duplicate.ps1` / `.log`, `dup-r1..r6.json`, `db-lead-verify.sql` | **CHECK 3**: the six-request budget probe — 422, honeypot (nothing stored), first store, **repeat answered with the same reference id**, a second identity, then 429 — plus the per-identity row counts in `core_db` |
| `final-403.ps1` / `.log`, `db-403-verify.sql`, `db-rbac-inspect.sql`, `db-columns.sql` | **CHECK 3**: the 401 → 403 → 200 ladder, the least-privilege principal's zero `UserRole` rows and zero effective permissions, and the absence of any row from the refused mutation |
| `check1-objectdb.ps1`, `term-check.txt` | **CHECK 1**: blob hashes (`hash-object`), object-DB presence (`cat-file -e`) and reachability (`rev-list --all --objects`) for the four flagged artefacts; and the code-point self-check that exposed a mis-typed probe term |
| `copy-probe.ps1`, `rc1-baseline-probe.ps1`, `product-served.html`, `product-baseline-rc1.html` | **CHECK 2**: source and edge keyword counts with a positive control, and the **pre-change artifact re-measured with the same decoder** (the first attempt's zeros were a decoding artefact) |
| `run-rc4-web-build.ps1` / `rc4-web-build.log`, `compose.web-rc4.yml` | the corrected-copy image (`aria864-web:rc4`) and the single-service redeploy with its one-file rollback |
| `run-full-suite.ps1`, `full-suite.log/.out/.err`, `run-isolated-rerun.ps1`, `isolated-rerun.log/.err` | **CHECK 4**: the full run's verbatim summary, and the isolation re-run that separated six load artefacts from one stale expectation |
| `f87-03-before.ps1` / `.log` | **F-87-03, before**: the stale assertion failing verbatim — `Expected … "ver": 8` vs `Received … "ver": 7` on the real product path |
| `f87-03-after.ps1` / `.log` | **F-87-03, after**: the corrected assertion passing alone, plus `prettier --check` and `eslint` on the changed file |
| `f87-03-focused.ps1` / `.log/.out/.err` | **C-8**: the 12-suite revocation/JWT set in band — `12 passed`, `284 passed / 284`, 15.133 s |
| `run-full-suite-after-f87-03.ps1`, `full-suite-after-f87-03.log/.out/.err` | **C-5**: the first post-correction full-suite run — `0 failed`, `360 of 361` suites, `5,575 of 5,588` tests, 188.175 s |
| `run-full-suite-final.ps1`, `full-suite-final.log/.out/.err` | **C-5, the committed bytes**: the full suite re-run on the final tree (after the one-line split), with `SPEC_SHA256` recorded in the log — `0 failed`, `360 of 361` suites, `5,575 of 5,588` tests, 215.149 s |
| `f87-03-final-gates.ps1` / `.log` | the corrected assertion passing alone on the final tree, and `eslint` exit 0 for the changed file |
| `f87-03-closure-check1b.ps1` / `.log` | **C-1/R-10**: per-artefact content hashes, object-DB presence, `--full-history` commit counts, the **12** refs on the reachability path, the code-reader greps, and the proof that nothing was deleted |
| `f87-03-closure-check1.ps1` / `.log` | the first pass, kept **because it was wrong**: its path-limited `git log` returned a false zero for every path (no `--full-history`), which §35.3 records as a measurement correction |
| `f87-03-closure-staging.ps1` / `.log`, `product-closure.html` | **staging re-validation**: container/image IDs, health, loopback ports, volumes, the edge probe — and the F-87-02 keyword counts on the deployed artifact |
| `f87-03-closure-db.sql` / `.out`, `f87-03-closure-db-actions.out` | **the database re-read**: database/role identity, one tenant, 4 lead rows with no duplicate email, the two accounts from §18/§18.1, and the audit actions read with the **correct** pattern (`admin_bootstrap_completed`) |

**Reproduction, in order** (PowerShell, from `E:\Ariya-Dev`):

```powershell
git log --oneline -1                                  # 7eb98d7
cd apps\api; node ..\..\node_modules\typescript\bin\tsc --noEmit                      # exit 0
node --experimental-vm-modules ..\..\node_modules\jest\bin\jest.js --runTestsByPath `
  src/platform/identity/admin-bootstrap/admin-bootstrap.spec.ts                        # exit 0

.tmp-87\run-probe-credential.ps1 -Image aria864-api:rc2 -Style winps   # bom_prefixed=YES
.tmp-87\run-probe-credential.ps1 -Image aria864-api:rc3 -Style winps   # bom_prefixed=NO

.tmp-87\nr4-e2e.ps1 ; .tmp-87\nr4-login-proof.ps1                      # login 200

.tmp-87\scopea-public.ps1 ; .tmp-87\lead-recheck.ps1
.tmp-87\admin-acceptance.ps1 ; .tmp-87\rc3-reacceptance.ps1

# the four closure checks
.tmp-87\check1-objectdb.ps1                                          # CHECK 1: hashes + reachability
.tmp-87\run-rc4-web-build.ps1 ; .tmp-87\rc1-baseline-probe.ps1        # CHECK 2: rc4 vs a re-measured rc1
.tmp-87\copy-probe.ps1                                               # CHECK 2: keyword probe, edge + source
.tmp-87\final-duplicate.ps1                                          # CHECK 3: dedupe inside the window
.tmp-87\final-403.ps1                                                # CHECK 3: the 401/403/200 ladder
.tmp-87\run-full-suite.ps1 ; .tmp-87\run-isolated-rerun.ps1           # CHECK 4: 5588, then the 3 suites alone

# the second closure session (F-87-03 / C-8, C-1 re-verification, staging re-validation)
.tmp-87\f87-03-before.ps1                                             # the stale assertion, failing verbatim
.tmp-87\f87-03-after.ps1                                              # the corrected assertion + prettier + eslint
.tmp-87\f87-03-focused.ps1                                            # 12-suite revocation/JWT set: 284/284
.tmp-87\run-full-suite-after-f87-03.ps1                               # the full suite again: 0 failed
.tmp-87\run-full-suite-final.ps1                                      # ...and once more on the committed tree
.tmp-87\f87-03-final-gates.ps1                                        # the corrected test alone + eslint on the file
.tmp-87\f87-03-closure-check1b.ps1                                    # artefact hashes + the 12 reachable refs
.tmp-87\f87-03-closure-staging.ps1                                    # the stack, unchanged and healthy
Get-Content .tmp-87\f87-03-closure-db.sql -Raw | docker exec -i aria864-postgres psql -U aria_user -d core_db -t -A -f -
```

## 34. Final deployment recommendation

# CONDITIONAL GO FOR SCOPE A — narrowed at closure

**What changed since this section was first written.** The four bounded checks this phase deferred were
executed and are recorded above: the secret-artefact **disposition** (§7.1 — still approval-bound, and
nothing was deleted), the public **copy correction** (§19.1 — closed and measured through the edge
against a re-measured pre-change baseline), the **runtime 403** (§18.1 — verified from a real
least-privilege session), the **dedupe** measurement (§20.1 — the repeat submission returned the
original reference id), and the **full suite** (§9.1). Three closed cleanly. The fourth produced a
finding, and that finding is why this verdict is not a plain GO.

**What changed in the second closure session (§35).** The finding was **repaired under the owner's
explicit authorisation**: the stale expectation now asserts the highest dead version and enforces it
through the deny-set's own `apply()`, the focused revocation/JWT set is 284/284, and the **complete API
suite is green — 0 failed, on the same 361 suites and 5,588 tests** as the run that found it. So
**C-5 and C-8 are closed**, and the reasons this is still not a plain GO are down to **three
permissions**: the purge approval (C-1/R-10, now a four-decision manifest), the business approvals
(C-6), and the production authorization (C-7).

**Why not plain GO — three items, and none of them is a defect in the artifact.**

1. **The workstation purge is still an approval** (R-10). §35.5 makes the instruction precise — the two
   `.git` checkpoint copies (exactly **12 refs of 111** are on the reachability path), the files on
   disk, and the correction that today's 86.7 MB `ERP_Complete_v1.xml` was never staged — but no file
   was deleted without the owner's word, and none was.
2. ~~**The full suite is not green** (§9.1)~~ **CLOSED.** The 6 load artefacts were re-measured green in
   isolation, and the 1 deterministic failure — a **stale test expectation** (**F-87-03** / R-11) whose
   expected value contradicted the deny-set rule the product implements and documents — was corrected
   in the second closure session, after which the complete suite reports **0 failed** on unchanged
   suite and test totals (§35.2). No product file changed; the comparison operator was never in scope.
3. **The external decisions are unchanged**: the business approvals behind R-2 (pricing) and R-3
   (registration), and the production authorization C-7, are outside this report's authority.

**Why not NO-GO.** Nothing in the artifact is insecure, unreliable or dishonest: no active exposed
credential, no authentication bypass, no privilege escalation, no tenant-isolation failure, no data
loss, no broken essential workflow, no unverified artifact — and the one deterministic test failure is
a *test* whose expectation contradicts the documented product behaviour, not a behaviour that
endangers anything. The High blocker that existed at the start of this phase — **F-87-01, lead intake
dead on the deployment** — was found, fixed and verified precisely because this phase insisted on real
acceptance instead of more unit tests, and the same insistence is what surfaced F-87-03 now.

| # | Condition | Owner | Exit test | Status at closure |
|---|---|---|---|---|
| C-1 | Complete the workstation purge of the checkpoint refs and the ignored key files (§7 steps 1–2), then re-run the scanner | operator | the 156 checkpoint-only findings disappear | **`PENDING_OWNER_APPROVAL`** — re-measured at the second closure: 4 targets, **12 refs of 111** on the reachability path, split into decisions A–D (§35.5); nothing deleted |
| C-2 | Close F-87-02: name the HR and correspondence families in the public copy | product/content | the keyword probe returns hits for both | **CLOSED** — measured through the edge with a positive control (§19.1) |
| C-3 | Measure duplicate handling inside the dedupe window at runtime | API | a spaced-out pair of submissions yields exactly one row | **CLOSED** — the repeat returned the original reference id (§20.1) |
| C-4 | Exercise the runtime **403** path with a least-privilege account (NR-10) | API | a 403 (not a 401) from a real session | **CLOSED** — 403 with 200/401 controls; no unauthorized write (§18.1) |
| C-5 | Run the full API suite once on a quiet machine (CG-4.6) | engineering | only the documented NR-5 load artefact, or nothing | **CLOSED — exit test met**: after the C-8 correction, **0 failed**, 360 passed suites, 5,575 of 5,588 tests, 215.1 s on the final tree (§35.2) |
| C-6 | Obtain the business approvals behind R-2 (pricing) and R-3 (registration) | business | an approved price list / invitation flow | **OPEN — external** (unchanged) |
| C-7 | Obtain explicit production authorization, then walk §29 | deployment | §29 items 1–18 signed and item 8 green | **OPEN — external** (unchanged) |
| C-8 | Correct the stale expectation in `auth.service.spec.ts` that asserts the post-increment version (F-87-03 / R-11) | engineering | `npm test` green on a quiet machine | **CLOSED at the second closure** — expectation corrected to the highest dead version, value enforced through `apply()`; focused set 284/284, full suite 0 failed (§35.1, §35.2) |

### The nineteen required answers

1. **Is Release Scope A fully defined?** **Yes** (§2). One of its two stated exclusions has since been
   closed — the HR/correspondence *copy* (R-1, §19.1) — so only browser-level layout verification
   (R-4) remains an exclusion.
2. **Are all Critical and High security findings addressed?** **Yes.** NR-4 is fixed and verified
   (§8); the key material is real but inactive and absent from branch, image and remote, with its
   purge named as an approval (R-10). No Critical finding remains open.
3. **Are the 67 secret findings classified?** The count was **re-derived: 196 findings, all
   classified** (§6) — 156 confined to tool checkpoints, 40 in real commits and all
   fixtures/placeholders. "67" is recorded as unreproducible from the artifact it came from. The
   closure session added the per-artefact disposition (§7.1) and one correction: the 86.7 MB
   `ERP_Complete_v1.xml` on disk today is **not** any of the three XML revisions in the object
   database, so the purge retires two different copies and must do both.
4. **Are exposed private keys revoked, rotated, or formally blocked pending authorization?** **Blocked
   pending authorization** (R-10), with the technical case against rotation: a campaign JWT signing
   key that is not the active deployment key (`kid` mismatch) and never reached a shared surface.
5. **Is `operator_file` correctly supported or formally documented as unsupported?** **Supported and
   fixed** (§8) — and the reader now also *refuses* a file that is not exactly one plain-text UTF-8
   credential.
6. **Can the first administrator log in reliably?** **Yes** — 200 with a credential written by the
   operator's own tooling, on a fresh installation, from the release artifact (§8).
7. **Do protected administrative operations work?** **Yes** — `/auth/me`, `/users/directory`,
   `/rbac/roles`, `/rbac/permissions` all 200 with a real session; 401 without a token or with a forged
   one (§18); and **403** — not 401 — for an authenticated principal that lacks the permission, measured
   from a real least-privilege account created through the product's own `POST /users` (§18.1).
8. **Is the API image verified?** **Yes** — `rc3`, `sha256:60211139…d39175`, built from `7eb98d7`,
   running in staging, non-root, no secrets inside (§13–§14).
9. **Is the Web image verified?** **Verified as the serving artifact** (`rc1`,
   `sha256:6223dc36…18ab5f`); a rebuild from this tree succeeds but is not byte-identical, and that
   distinction is stated rather than blurred (§15).
10. **Is staging healthy and isolated?** **Yes** — 8/8 healthy, every published port on `127.0.0.1`,
    no production network or volume, and the API now runs the release candidate (§16).
11. **Do public lead-capture routes work?** **Yes, after F-87-01 was fixed** — 202 + a stored row with
    the right tenant, the honeypot storing nothing, invalid input refused, throttling active (§20), and
    **dedupe inside the window measured**: the repeat submission was answered with the *first*
    submission's reference id, and the database holds exactly one row per identity (§20.1).
12. **Does ROI behave correctly?** **Yes** — 200 with the complete contract; 422 for an invalid
    currency; 422 when a caller claims `VERIFIED_PRICE` and states the price itself; no personal data
    collected; no fabricated savings (§21).
13. **Is public pricing safely disabled?** **Yes** — `503 PRICING_DISABLED` from the server, decided
    before any database read (§23).
14. **Is public registration safely restricted?** **Yes** — `403` for a valid-shaped request *and* for
    one carrying `role: SUPER_ADMIN`; no public path mints a privileged account (§22).
15. **Are Persian RTL and responsive layouts accepted?** **Accepted in the artifact** (RTL, `lang`,
    Vazirmatn, breakpoints); browser-level layout remains `NOT_VERIFIED` (R-4).
16. **Are all required Scope A database integrations verified?** **Yes for the Scope A subset** (§11) —
    and the one runtime gap that answer used to name, dedupe handling (R-7), is now measured (§20.1).
17. **Are deferred Scope B capabilities clearly identified?** **Yes** (§3, §31) — and never claimed as
    ready.
18. **Is the production deployment checklist complete?** **Yes, and not executed** (§29); item 8 is a
    hard gate because F-87-01's class of defect is invisible to any build.
19. **Is Scope A technically ready for controlled production deployment?** **Yes, subject to C-1, C-6 and
    C-7.** The code, the images, the configuration contract and the acceptance evidence are in place.
    Since this answer was first written, the full suite went green (C-5) and the one-line
    test-expectation correction was made under the owner's authorisation (C-8) — §35. What remains is
    one approval-bound cleanup (C-1), the two external business decisions (C-6), and a production
    authorization this report explicitly does **not** grant (C-7).

**No production deployment was performed. No production resource was modified. No Phase 8.6.5 was
created.** The next action is a human decision on C-1, C-6 and C-7 — not another pre-release phase.
The second closure session's own report is **§35**.


**Ignored-but-present files that matter.** Four files are excluded from Git yet exist on this
workstation: `ERP_Complete_v1.xml` (86.7 MB, 32 PEM markers), `.tmp-w4f-keyset.json`,
`.tmp-w4f-campaign.env`, and `apps/web/qa-w3-close.js`. They do not appear in `git status` because
they are ignored — which is why the tree *looked* clean — and §5/§7 treat them as a decision rather
than as a non-event.

**Two inherited numbers that did not survive re-derivation.** The secret-finding count (67 → **196**,
§6) and the bootstrap's "audit row" claim (the row is present; the earlier probe used the wrong
`action` pattern, §18). Everything else in this report was measured here.


## 35. Closure — the token-revocation expectation corrected, the artefact disposition re-verified, Scope A decided

**Session:** 2026-10-31 (second closure session). **Branch at entry:** `ui-redesign` @ **`24ceb73`**.
**What this session was allowed to change:** the stale Token Revocation test expectation, its own
documentation, and this report. Nothing else. **No production resource was touched, no staging
container was recreated or replaced, no database row was written, and no file or Git ref was
deleted.**

### 35.1 F-87-03 — root cause, the correction, and the invariant it preserves

**Root cause, verified in source and in Git history.** `PrincipalRevocationService.revoke()` commits
the durable bump (`User.tokenVersion += 1`) and then records *and* publishes the **highest DEAD**
version (`committed − 1`), in a 20-line rationale written into the producer. `auth.service.spec.ts`
still asserted the pre-`36376af` value — `ver: 8` for a row taken to 8. Commit **`36376af`** reversed
that semantic in the producer and **`597a0fc`** wired the **real** service into this spec's dependency
graph, so the assertion began measuring product code against an expectation written for the earlier
contract. The failure was therefore in the *expectation*, and it was settled by reading the contract
out of **both enforcement points** rather than out of the test:

| Where the value is read | The rule, as written in the code | File |
|---|---|---|
| the deny-set | `isRevoked(userId, ver)` is `ver <= entry.ver` — *"True when `(userId, ver)` is at or below the highest revoked version"* | `apps/api/src/platform/auth/token-revocation.ts` |
| the wire contract | `platform.revocation@v1`'s `ver` is what `registry.apply()` writes as the deny level, so the event's `ver` **is** the highest dead version by definition of its own consumer | `token-revocation.ts` (`apply` → `record`) |
| the cold path | `CorePrincipalStatusAuthority` answers `revoked` only when the durable `tokenVersion` is **AHEAD** of the token's `ver`; a token ahead of the row answers `active` | `auth/principal-status.core.ts`, pinned in `principal-status.core.spec.ts` |

Publishing the live version would deny exactly the token the user receives by authenticating again —
the `36376af` symptom (200 at login, then 401 on every protected request). **The declared contract and
the implementation agree**, so the correction is legitimate and the comparison operator was not part of
it.

**The correction — one file, `apps/api/src/auth/auth.service.spec.ts`.** The expectation now asserts
`ver: 7` for a row taken to 8; the test's own title and doc-comment state *"the highest DEAD version"*
and why; and the exact payload handed to the publisher is **fed back into a real
`InMemoryRevocationRegistry` through `apply()`** — the same entry point a cross-process feed uses —
so the wire value is enforced, not merely compared:

- `registry.isRevoked('user-1', 6)` → **true** — older versions stay revoked
- `registry.isRevoked('user-1', 7)` → **true** — the version the act superseded is dead
- `registry.isRevoked('user-1', 8)` → **false** — the version the act created, i.e. the one the next
  legitimate login mints from the committed row, is accepted
- `expect(result).toBe(8)` — unchanged: the caller still receives the committed version

**Security invariants preserved (nothing in this list was modified).** `isRevoked` remains `<=`, not
`<`; no revocation check was disabled, skipped or made conditional; nothing was added to the token's
lifetime; JWT validation, the `alg` pin, the audience/issuer assertions and the `ver`-claim check are
untouched; no unrelated expectation was edited and no test was reordered, renamed away or hidden; the
producer correction `36376af` stands exactly as committed.

### 35.2 Measured results — the corrected assertion, the focused regression set, and one full-suite run

**1. The corrected assertion, alone** (`jest auth.service.spec.ts -t "publishes the revocation event"`,
in band): **PASS** — 1 passed, 32 skipped, 33 total, 7.551 s.

**2. The focused regression set** — the suites that own the contract the expectation touches, run
together in band on the same tree (`f87-03-focused.log`):

```
Test Suites: 12 passed, 12 total
Tests:       284 passed, 284 total
Time:        15.133 s
```

`auth.service.spec.ts` · `principal-revocation.service.spec.ts` · `principal-status.core.spec.ts` ·
`guards/principal-status.guard.spec.ts` · `guards/jwt-auth.guard.spec.ts` · `token-revocation.spec.ts` ·
`token-revocation-feed.spec.ts` · `token-contract.spec.ts` · `token-issuer.spec.ts` ·
`token-verifier.spec.ts` · `token-policy.spec.ts` · `messaging.gateway.spec.ts` (the WebSocket surface
that asks the deny-set about live sockets). **Exit 0, no narrowing, no skipped assertion.**

**3. The complete API suite, once, on a quiet machine — run twice, and the second run is the one that
describes the committed bytes.** The workspace's own `npm test`, unchanged and unnarrowed, with no
Docker build or browser competing. The first run (`full-suite-after-f87-03.err`) was made right after
the correction; one added line was then split so that prettier would not want to rewrap it, and since a
green run must describe the artifact that ships, the suite was run **again on the final tree**
(`full-suite-final.err`, with `SPEC_SHA256=1C3D0B9A…CC3D1E` recorded in the log and exactly one file
changed in `apps/api`):

```
Test Suites: 1 skipped, 360 passed, 360 of 361 total
Tests:       13 skipped, 5575 passed, 5588 total
Snapshots:   0 total
Time:        215.149 s
Ran all test suites.
```

The two runs agree on **every** count (0 failed; 360 passed suites; 5,575 of 5,588 tests; 13 skipped);
only the wall time differs (188.2 s → 215.1 s), which is the machine, not the code.

| | Before the correction (§9.1) | After the correction (final tree) |
|---|---|---|
| Suites | 3 failed, 1 skipped, 357 passed (360 of 361) | **0 failed**, 1 skipped, 360 passed (360 of 361) |
| Tests | 7 failed, 13 skipped, 5,568 passed (5,588) | **0 failed**, 13 skipped, 5,575 passed (5,588) |
| Time | 272.3 s | 215.1 s |
| Verdict | 6 load artefacts + 1 deterministic stale expectation | **PASS** |

**The suite total is identical (361) and the test total is identical (5,588)**, so the green result
was not reached by skipping, deleting, reordering or suppressing anything; the 7 previously-failing
tests are the 7 that now pass. The three suites that were red under load in §9.1 —
`runtime-policy.spec.ts`, `admin-commercial-documents.controller.spec.ts` (14.8 s) — and NR-5's own
`report-export.spec.ts` all **PASS** in this run as well, which is consistent with the load diagnosis
and does not need to be re-litigated. **`C-5`'s exit test — "only the documented NR-5 load artefact,
or nothing" — is now met by the stronger of its two branches.**

**The other gates on the changed file.** ESLint (`node node_modules/eslint/bin/eslint.js
src/auth/auth.service.spec.ts`) exits **0**. Prettier is reported honestly rather than conveniently:
the file is **not** prettier-clean at HEAD either (74 lines differ from prettier's output at HEAD, 95
after this change), and the difference is a pre-existing block that prettier would re-indent — not
something this commit introduced. The question that matters was therefore asked directly: are the
**added** lines conforming? Comparing prettier's own output against the file with leading whitespace
stripped shows the added lines match exactly once one over-long line was split, and that split is why
the suite was re-run.

### 35.3 The four cleanup targets, re-measured by content (C-1 / R-10)

**Nothing was deleted, moved, rotated or garbage-collected.** Every row below was measured again in
this session (`f87-03-closure-check1b.ps1` / `.log`), and the identifier that decides is the **content
hash**, not the file name.

| # | Target | Size / mtime | Content fingerprint | In the object DB? | Reachable from a ref? | Path revisions in history | On a branch? | Code readers | Filesystem copy |
|---|---|---|---|---|---|---|---|---|---|
| 1 | `.tmp-w4f-keyset.json` | 2,294 B · 2026-10-20T10:51 | blob `9d60b72573e8c792e0884a042fe9c4f00af105df` | **yes** | **yes** — checkpoint namespace only | 1 | **0 commits** | **0** | present |
| 2 | `.tmp-w4f-campaign.env` | 9,893 B · 2026-10-20T10:54 | blob `03e3a90c788b18f97b2d5612df509879d3b9f4c3` | **yes** | **yes** — checkpoint namespace only | 1 | **0 commits** | **0** | present |
| 3 | `ERP_Complete_v1.xml` | 86,732,925 B · 2026-10-29T22:39 | on-disk `565cab74392db7f90e1d73eeefb99ef57a076f81` | **NO** — this exact content was never staged | no | 3 historical revisions **do** exist: `25e8cff1…`, `ee8a4191…`, `2a711b5d…` (22 commits on the path) | **0** | **0** | present |
| 4 | `apps/web/qa-w3-close.js` | 15,578 B · 2026-10-19T16:48 | blob `27b39ef7e53de244ce6657729cb0d693216377e9` | **yes** | **yes** — checkpoint namespace only | — | **0** | **0** | present |

**The checkpoint namespace, measured.** `111` refs under `refs/cline/checkpoints/*`, pointing at
`111` distinct commits. The complete set of refs on the reachability path to the two sensitive blobs
is **12**, not 111 — these, and only these, are what a purge would have to handle for targets 1 and 2:

```
refs/cline/checkpoints/1792263538757_gumbk/2      refs/cline/checkpoints/1792525556616_pw75a/1
refs/cline/checkpoints/1792478721081_znudi/2      refs/cline/checkpoints/1792529657513_z0ql4/1
refs/cline/checkpoints/1792478721081_znudi/3      refs/cline/checkpoints/1792529657513_z0ql4/2
refs/cline/checkpoints/1792501606109_ay2ny/1      refs/cline/checkpoints/1792531381481_29bes/1
refs/cline/checkpoints/1792504825789_8zxob/1      refs/cline/checkpoints/1792532318423_uhdfz/1
refs/cline/checkpoints/1792516461154_s2wtw/1      refs/cline/checkpoints/1792533733261_87335/1
```

**What those 12 refs also carry — a cost the owner must see before approving.** Each tip is a
*"cline checkpoint session=… run=1"* snapshot containing **121–264 other tracked files** (the code as
it stood in that session), and the two sensitive blobs sit in the tip's parent, an *"untracked files
on cline checkpoint"* snapshot that holds 555–653 files (mostly other `.tmp-*` scratch). So
"delete the 12 refs" is **not** a key-only operation: it also discards the session snapshots those
refs name. **The 7 `refs/heads/cline/*` branches are outside this manifest and are not part of it**;
no ordinary branch and no shared history is in scope for any item here.

**A measurement correction worth recording.** The first closure pass ran `git log --all -- <path>`
and got **0 commits for all three paths** — a reassuring zero that was **false**. This namespace is
merge-heavy, so path-limited history is simplified away unless `--full-history` is passed; with it,
all three paths resolve to **22 commits each** and §7.1's numbers are confirmed. The zeros were
discarded, not reported.

### 35.4 Runtime dependency on any of the four — analysed, not assumed

| Question | Answer | Level |
|---|---|---|
| Does any source, script, build step, compose file or test read `.tmp-w4f-*`? | **No** — `git grep -I -l 'tmp-w4f'` over `*.ts *.tsx *.js *.cjs *.mjs *.json *.yaml *.yml *.sh *.cmd` returns **0 files** | verified in source |
| Does anything read `ERP_Complete_v1.xml`? | **No** — same grep pattern for that name: **0 files**. Only `.gitignore:122` and report prose mention it | verified in source |
| Does anything read `apps/web/qa-w3-close.js`? | **No** — **0 files** | verified in source |
| Are they inputs to the built images? | **No** — they are ignored and never copied into any image; §14/§15 list what the images contain, read from the images themselves | verified in docker |
| Is the XML being held open by a running process right now? | **NOT_VERIFIED as an OS-level fact** — open-handle enumeration is not available on this workstation. What *is* verified: nothing in the tree reads it, and its `LastWriteTime` still reads **2026-10-29T22:39:38**, i.e. no run since this mission began has touched it | verified locally (mtime) / not verified (handles) |
| Would removing all four change any behaviour? | **No.** The only readers would be the application, a build or a test, and none exists; the two sensitive blobs were never on a branch, so no checkout could miss them either | verified in source + Git |

### 35.5 Cleanup authorization — what is *not* authorized, and the exact manifest to approve

**Status: `PENDING_OWNER_APPROVAL` (R-10), unchanged. Has any cleanup been performed without approval?
NO.** Re-verified in this session: both `.tmp-w4f-*` files still exist, `ERP_Complete_v1.xml` still
exists, `qa-w3-close.js` still exists, the checkpoint namespace still holds **111** refs, and no
`git gc`, `git prune`, reflog expiry or history rewrite was run.

The manifest asks for **four separable decisions**, because these are four different operations and
approving one is not approving the rest:

| # | Decision the owner is asked for | Exact target | Effect | Recovery |
|---|---|---|---|---|
| **A** | delete the two ignored **files** on disk | `.tmp-w4f-keyset.json`, `.tmp-w4f-campaign.env` | removes the workstation copies of the campaign JWK set and its PEM-bearing env file | **none** — the content is not reproducible |
| **B** | delete **12 Git refs** in the checkpoint namespace | the 12 refs listed in §35.3 | the two sensitive blobs become unreachable from any ref **and** those 12 session snapshots (121–264 tracked files each) are discarded | **none** for the snapshots; the blobs remain in the object DB until (D) |
| **C** | delete the 86.7 MB local **file** | `ERP_Complete_v1.xml` (`565cab74…`) | removes today's document export, which is **not** the content in history | re-exportable from the source tree if the Repomix step is re-run |
| **D** | run **object storage reclamation** after A–C | `git gc` / `git prune` / reflog expiry | finally drops the unreachable blobs from `.git`, as do the 3 historical XML revisions | **none** — this is the irreversible step, and it is *not* required to stop the material being reachable or shipped |

Recommended order **only if the owner approves**: A → B → C → D, with a `git fsck` and a scanner
re-run between B and D, then §32's exit test ("the 156 checkpoint-only findings disappear"). **None
of A–D is authorized by this report, and none was performed.** Decisions B and D touch no ordinary
branch and no shared history; decisions A and C touch only this workstation.

### 35.6 The accepted staging release, re-inspected (not rebuilt)

Nothing was recreated, redeployed or restarted. Read from the running stack (`f87-03-closure-staging.log`):

| Item | Measured now | Matches §13–§16? |
|---|---|---|
| `aria864-web` | `cef099301186` · `aria864-web:rc4` (`sha256:192069f7…c06d8e`) · healthy, up ~1 h · `127.0.0.1:34000→3000` | **yes** — the corrected-copy image, unchanged |
| `aria864-api` | `9f970d502add` · `aria864-api:rc3` (`sha256:60211139…d39175`) · healthy, up 9 h · `127.0.0.1:34001→3001` | **yes** — the release candidate (§14) |
| edge, postgres, redis, rabbitmq, minio, mailpit | all **healthy**; every published port bound to **127.0.0.1** | **yes** — 8 of 8 healthy |
| images retained | `rc1` `6223dc36…`, `rc1-recheck`, `rc2`, `api:rc1` all still present — **no historical image was overwritten** | **yes** |
| volumes | `aria864_postgres_data_pgv`, `aria864_redis_data`, `aria864_rabbitmq_data`, `aria864_minio_data`, `aria864_mailpit_data` — **no production volume mounted** | **yes** |
| database identity | `aria864-postgres`, database **`core_db`**, role **`aria_user`**, search path `"$user", public` | **yes** |
| tenancy | **1** `Tenant` row, code **`aria864`** — the cross-tenant row-level denial therefore stays `NOT_VERIFIED` as a *coverage* boundary, not a failure | **yes** |
| rows this phase left behind | `4` lead rows, **no duplicate email**; `admin864@aria.local` (`tokenVersion=5`) and `leastpriv87-…@aria-acceptance.test` (`tokenVersion=1`) both still present | **yes** |
| audit trail, re-read with the **correct** pattern | `admin_bootstrap_completed` × 1, `login` × 5, `login_failed` × 3, `password_reset_requested` × 4, `password_reset_success` × 4 (17 rows) | **yes** — and the trap is worth naming: a probe looking for `admin.bootstrap%` (dots) returns **0**, the same class of error §18 already withdrew once |
| production | no production container, volume, network or credential appears anywhere in the inspection | **yes** |

**Independent re-verification of the dedupe claim (C-3 / R-7) from the database rather than the HTTP
log:** the two submissions of one identity (`scopea-dup-…`) produced **one** row, the second identity
(`scopea-other-…`) one row, and the per-email uniqueness query returns **`none`** as violating rows.

**F-87-02 preserved, re-measured on the deployed artifact** — `/product` through the edge: HTTP **200**,
49,548 bytes, positive control «پلتفرم» **40**, منابع انسانی **3**, پرسنلی **2**, مرخصی **2**,
مکاتبات **5**, دبیرخانه **3**, plus `dir="rtl"` and Vazirmatn. **Identical to the numbers §19.1
recorded**, so the page that was corrected is still the page that is served, and no web image was
rebuilt for this session because no public source changed.

### 35.7 The condition matrix, updated at closure

Definitions are §34's, unchanged; only the status column moves.

| # | Condition (as defined in §34) | Owner | Exit test | Status at this closure | Level |
|---|---|---|---|---|---|
| **C-1** | workstation purge of the checkpoint refs and the ignored key files, then re-run the scanner | operator | the 156 checkpoint-only findings disappear | **`PENDING_OWNER_APPROVAL`** — manifest itemised into A/B/C/D in §35.5; **nothing deleted** | pending owner approval |
| **C-2** | close F-87-02 (name HR and correspondence in the public copy) | product/content | keyword probe returns hits for both | **CLOSED** (§19.1) — and **still** returning hits on the deployed artifact (§35.6) | verified through staging HTTP |
| **C-3** | measure duplicate handling inside the dedupe window at runtime | API | a spaced-out pair yields exactly one row | **CLOSED** (§20.1) — **re-verified in the database** at closure (§35.6) | verified against a staging database |
| **C-4** | exercise the runtime **403** path with a least-privilege account | API | a 403 (not a 401) from a real session | **CLOSED** (§18.1); the account it used is still present and intact (§35.6) | verified through staging HTTP + staging database |
| **C-5** | run the full API suite once on a quiet machine | engineering | only the documented NR-5 load artefact, or nothing | **CLOSED — exit test met**: 0 failed, 360 passed suites, 5,575 passed tests of 5,588 (§35.2) | verified locally (measured log) |
| **C-6** | obtain the business approvals behind R-2 and R-3 | business | an approved price list / invitation flow | **OPEN — external**, unchanged; both restrictions remain server-enforced | requires commercial approval |
| **C-7** | obtain explicit production authorization, then walk §29 | deployment | §29 items 1–18 signed and item 8 green | **OPEN — external**, unchanged; **no production deployment happened** | requires production authorization |
| **C-8** | correct the stale expectation in `auth.service.spec.ts` (F-87-03 / R-11) | engineering | `npm test` green on a quiet machine | **CLOSED** — expectation corrected, focused set 284/284, full suite 0 failed (§35.1, §35.2) | verified locally + verified in source |

### 35.8 What remains for the owner and for other parties — exactly three things

1. **Owner (technical):** the four separable cleanup decisions A–D in §35.5. Until they are taken, the
   material stays where it is: real, inactive, off-branch, off-image, off-remote, on this workstation.
2. **Business:** the price list behind R-2 and the invitation/tenant-membership flow behind R-3. Both
   features stay **server-enforced off** in the meantime (`503 PRICING_DISABLED`, `403` for
   registration).
3. **Deployment authority:** the production authorization behind C-7. §29 is prepared and unexecuted,
   and this report grants no such authorization.

Nothing else is outstanding on the technical side, and **no new phase is required to reach this
state**: the remaining items are permissions, not work.

### 35.9 Final acceptance matrix for Scope A

| Finding | Final status | Evidence / level |
|---|---|---|
| **F-87-03** — Token version assertion | **VERIFIED** (corrected) | §35.1 — expectation now `ver: 7`, enforced through `apply()`; verified in source + verified locally |
| **C-8** — Token Revocation regression | **VERIFIED** | §35.2 — focused set 12/12 suites, 284/284 tests; full suite 0 failed |
| **C-1 / R-10** — Sensitive-artifact cleanup | **`PENDING_OWNER_APPROVAL`** (targets itemised A–D) | §35.3, §35.5 — nothing deleted; verified in Git history + locally |
| **F-87-02** — HR/correspondence presentation | **VERIFIED** | §19.1 and re-measured §35.6 — verified through staging HTTP |
| **Duplicate Lead Intake** | **VERIFIED** | §20.1 and re-verified §35.6 — verified against a staging database |
| **Permission 403** | **VERIFIED** | §18.1 — verified through staging HTTP (403, with 401/200 controls) |
| **Authenticated 200** | **VERIFIED** | §18 — `/auth/me`, `/users/directory`, `/rbac/roles`, `/rbac/permissions` |
| **Full API suite** | **PASS** — 0 failed, 360 passed suites, 5,575 passed of 5,588 tests, 13 skipped, 215.1 s (final tree) | §35.2 — verified locally (measured log) |
| **Staging health** | **VERIFIED** — 8/8 healthy, loopback-only, running the release candidate | §35.6 — verified in docker |
| **Public pricing** | **`RELEASE_RESTRICTED`** — `503 PRICING_DISABLED`, decided before any database read | §23 |
| **Public registration** | **`RELEASE_RESTRICTED`** — `403`, including for `role: SUPER_ADMIN` | §22 |
| **Production deployment** | **`REQUIRES_PRODUCTION_AUTHORIZATION`** — not performed, not attempted | §29, §35.8 |
| Cross-tenant row-level denial | **`NOT_VERIFIED`** — coverage boundary: the deployment holds exactly one tenant | §18.1, §35.6 |
| Browser-level layout / responsive | **`NOT_VERIFIED`** — verification gap (R-4); artifact-level RTL accepted | §24 |

### 35.10 The fifteen closure questions, answered

1. **Does F-87-03 pass?** **Yes** — the corrected assertion passes alone, and inside a full green run
   (§35.1, §35.2).
2. **Does the Token Revocation implementation preserve the intended dead-version boundary?**
   **Yes** — the deny-set keeps the **highest dead** version (`revokedThrough = committed − 1`) and the
   comparison stays `ver <= entry.ver`; the cold path's "durable version ahead of the token" rule
   agrees with it, and neither was modified.
3. **Does a new legitimate token remain accepted?** **Yes** — after an act that takes the row to 7 or 8,
   the version the act created is **not** in the deny-set (`isRevoked(7) === false` after a row of 7;
   `isRevoked(8) === false` after a row of 8), so the next login's token works. This is the property
   the corrected test now enforces through `apply()`.
4. **Are old revoked tokens rejected?** **Yes** — every version at or below the deny level is refused
   (`isRevoked` → `token-revoked`), re-asserted in the corrected test and in the guard/gateway suites.
5. **Did the API regression run complete, and what was its result?** **Yes, once on the final tree:**
   `0 failed`, `1 skipped, 360 passed, 360 of 361` suites; `13 skipped, 5,575 passed, 5,588` tests;
   `215.149 s`. The run was repeated after the last source edit (a one-line split) so that the green
   result describes exactly the committed file — the counts are identical to the first post-correction
   run (§35.2).
6. **Are the four sensitive cleanup targets individually identified?** **Yes** — by content hash, size
   and mtime, not by name (§35.3).
7. **Is their Git reachability understood?** **Yes** — 22 commits per path; **12 of the 111** checkpoint
   refs are the complete reachability path to the two blobs; **0** branch commits; the snapshot cost of
   those refs is stated (§35.3).
8. **Is the local XML file distinguished from the historical Git objects?** **Yes** — the file on disk
   (`565cab74…`, 86,732,925 B) is **not in the object database at all**; history instead holds
   **three** older revisions (`25e8cff1…`, `ee8a4191…`, `2a711b5d…`), so the purge retires two
   different copies and both steps are needed (§35.3).
9. **Is any runtime dependency on these files present?** **No** — 0 code readers for all three names,
   not copied into any image, never on a branch; the only honest gap is OS-level open-handle
   enumeration, which is unavailable here and is stated as such (§35.4).
10. **Has any cleanup been performed without approval?** **NO** — files present, 111 refs intact, no
    `gc`/`prune`/reflog expiry/history rewrite (§35.5).
11. **Are F-87-02 and the public module descriptions still correct?** **Yes** — re-measured on the
    deployed artifact with a positive control and identical to §19.1 (§35.6).
12. **Is the accepted staging stack still healthy?** **Yes** — the same containers and image digests,
    8/8 healthy, loopback-bound ports, the same database and volumes, production absent (§35.6).
13. **Are pricing and registration restrictions preserved?** **Yes** — both remain server-enforced
    (`503 PRICING_DISABLED`; `403` for registration, including the privileged variant) (§22, §23).
14. **Is the latest report updated and committed?** **Yes** — this section and the status rows it
    supersedes are in the closure commit named in this report's header: two files, nothing else, and the
    four `PHASE_A_*` deletions stay out of it.
15. **Is Scope A still eligible for an explicitly authorized production deployment?** **Yes, subject to
    C-1, C-6 and C-7** — no unresolved Critical or High issue remains in the artifact; the open items
    are one owner-controlled local cleanup and two external authorizations (§35.11).

### 35.11 Final Scope A closure decision

# CONDITIONAL GO FOR SCOPE A — conditions reduced to three, none of them a defect in the artifact

**Why GO is not available yet.** Three items stand between this release and an unconditional GO, and
none of them is something this project can repair by itself:

1. **C-1 / R-10** — the workstation key-material purge is a **decision**, not work. The material is
   real but inactive, is on no branch, in no image and on no remote, and its only copies are this
   workstation's disk and this `.git`'s checkpoint namespace. The manifest (§35.5) is now precise
   enough to approve or reject **item by item**.
2. **C-6** — the business approvals behind R-2 (pricing) and R-3 (registration).
3. **C-7** — the production authorization, which this report explicitly does **not** grant.

**Why it is a GO and not a NO-GO.** Every condition of the NO-GO branch was checked and none holds:
Token Revocation is intact and now test-enforced **at the wire boundary**; no active exposed credential
exists in a deployable artifact or an operational service; authentication and authorization pass (the
401 → 403 → 200 ladder, with controls); tenant isolation shows no failure; Lead Intake works and
deduplicates; staging is healthy; and the one deterministic red test that existed at the previous
closure is **fixed** — with the full suite green on **the same 361 suites and 5,588 tests** as the run
that found it.

**No production deployment was performed. No production resource was modified. No numbered phase was
created. No file, ref, image, container, database row or credential was deleted, rotated or replaced.**
The technical file on Scope A is closed; what remains is three permissions.

