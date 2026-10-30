# PHASE 8.1 — HONEST PUBLIC SURFACE AND REAL LEAD INTAKE

**Date:** 2026-10-29
**Branch:** `ui-redesign`
**Predecessor:** `docs/reports/PHASE-8.0-COMMERCIAL-WEBSITE-AUDIT.md`
**Scope:** remove the two ways the public site was untruthful (fabricated pricing/commercial claims; forms that reported success while discarding input), give the existing `Lead` capability a real HTTP surface, resolve the duplicate `/` route, and verify all of it.

---

## §1 Guardrails held during this phase

- The **repository** was edited; `ERP_Complete_v1.xml` was not (it is a stale extension of the repository — see PHASE 8.0 §1).
- One database change, additive and disclosed in §5, applied to the **development** database (`localhost:15433`, `ariya-dev-postgres`). Nothing else was written to any database; the verification probe in §8 removes its own rows and reports the table count before and after.
- No service was restarted, no container rebuilt, no commit created. `docker ps` still shows the same thirteen containers up; the running `aria-erp-api` image therefore serves the OLD code until it is rebuilt — stated because "the code is fixed" and "the deployment is fixed" are different claims.
- Existing project work was **reused, not replaced**: `BookDemoForm`, `ContactForm`, `bookDemoFormSchema`, `contactFormSchema`, `newsletterFormSchema`, `RateLimitMiddleware`, `LeadService`, `PrismaService`, `@Public()`, `Alert`, `Input`, `Select`, `Textarea`, `Button`.

## §2 Contracts inspected before writing code

**API:** `app.module.ts` (265 lines, composition root + `APP_GUARD` order), `core-app.module.ts`, `main.ts` (global prefix `api/v1`, `ValidationPipe` with `whitelist: true` **and `forbidNonWhitelisted: true`**, helmet, explicit CORS builder, `WsAdapter`), `common/request-context.service.ts` (+ middleware), `common/rate-limit.middleware.ts` (Redis-backed, Redis-down = 503 deny), `auth/decorators/public.decorator.ts`, `tenant/tenant-context.guard.ts` (*"It never refuses… a `@Public()` route has no principal and passes through untouched"*), `runtime-datasources.ts`, `architecture-boundaries.spec.ts` (31 rules, incl. "no business module imports another business module's directory" over `commerce|hr|production|financial|correspondence`), `config/env.validation.ts` (Zod), `prisma/core/schema.prisma`, `lead/lead.service.spec.ts`.

`Web`: `jest.config.js` (next/jest, `testMatch src/**/*.spec.{ts,tsx}`, `@/` → `src/`), `lib/constants.ts` (`API_ENDPOINT = NEXT_PUBLIC_API_URL + '/v1'`), `lib/validation.ts`, `components/ui/*`, `components/forms/{BookDemoForm,ContactForm}.tsx`, the three `app/api/*` handlers, `(marketing)/{pricing,contact,request-demo}` pages, `apps/web/.env.example` and the compose file's web environment.

Two constraints discovered here decided the design:

1. **A public route has no tenant.** `LeadService` derives its tenant from `RequestContextService`, so it *must* refuse on a session-less request. The tenant for public intake therefore had to become a **configuration fact**.
2. **Any field the form sends must exist in the DTO**, because `forbidNonWhitelisted: true` turns an undeclared field into a 422. That is a feature: it makes "the form, the API and the table agree" mechanically enforced rather than hoped for.

## §3 The public lead intake contract (API)

**Route:** `POST /api/v1/public/leads` — `apps/api/src/lead/public-lead.controller.ts`, `@Public()`, `@HttpCode(202)`.

- **It answers with what it did**, never with a generically cheerful envelope: `{ accepted, stored, reference, deduplicated }`. A honeypot hit returns `accepted: true, stored: false` (a bot learns nothing; the log records `ip` and no payload).
- **Fail-closed tenant resolution** — `LeadService.createFromPublicSite` (`apps/api/src/lead/lead.service.ts`): resolves `Tenant.code` from `PUBLIC_LEAD_TENANT_CODE`.
  - unset → `503 LEAD_INTAKE_NOT_CONFIGURED`
  - unknown code → `503 LEAD_INTAKE_TENANT_NOT_FOUND`
  - Because the tenant is configuration, **nothing in the request can influence it** — verified by a test that sets an ambient `tenantId` of another tenant and asserts the row still lands in the configured one.
- **Duplicate submissions are answered, not duplicated:** a repeated `(tenant, email, leadSource)` inside ten minutes returns the existing lead id with `deduplicated: true`. Verified against real Postgres in §8.
- **Abuse bounded before the handler** — `common/rate-limit.middleware.ts` gains a `public-lead` route class with its **own** budget (`PUBLIC_LEAD_RATE_LIMIT_MAX`, default 5 per `PUBLIC_LEAD_RATE_LIMIT_WINDOW_SECONDS`, default 3600) instead of inheriting the auth lockout's 5-per-15-minutes. The middleware now honours per-route overrides; auth behaviour is unchanged (its existing spec still passes).
- **DTO is an allow-list** — `apps/api/src/lead/dto/create-public-lead.dto.ts`: `name`, `email`, `company`, `phone`, `industry`, `companySize`, `modulesInterested`, `notes`, `jobTitle`, `timeline`, `leadSource` (3 permitted values), `companyWebsite` (honeypot). Every one of them is a column of `core_db."Lead"` after §5.
- **`name` is required except for a newsletter opt-in**, expressed with `@ValidateIf` rather than by inventing a name.
- **Registered in both Core-owning roots** (`app.module.ts` *and* `core-app.module.ts`) so the guarantee does not exist in one deployable and not the other; this is what the two modules already do for `PlatformAuditModule` and `PlatformRevocationModule`.
- **`LeadService` and its internal routes are untouched in spirit:** list/assign/status remain Phase 8.5's work and are deliberately absent rather than half-built.

## §4 The browser → Next → API leg (web)

- **`apps/web/src/lib/lead-intake.ts`** — the single server-side forwarder. It maps five outcomes (202 success, 422 invalid, 429 rate-limited, 503 not-configured, transport failure) to five **true** Persian sentences, and it deliberately does **not** log the submission: a lead is a person's name, address and telephone number, and a log line is not a place to keep them. `INTERNAL_API_URL` (optional, server-only, including the version segment) exists because in the containerised deployment `localhost:3001` inside the web container is the web container.
- **The three route handlers were reimplemented** (`app/api/{book-demo,contact,subscribe}/route.ts`): validate with the project's existing zod schema, forward through `lead-intake`, answer with the real status and the real message. The `console.log` calls, the `// TODO` comments, the `{ success: true }` envelopes, the English messages and the wildcard `Access-Control-Allow-Origin: *` preflight are gone.
- **The project's own forms were wired in rather than rewritten**: `(marketing)/request-demo/page.tsx` now renders `BookDemoForm` and `(marketing)/contact/page.tsx` renders `ContactForm`. Both forms gained what honesty requires:
  - a **honeypot** field (off-screen, `aria-hidden`, `tabIndex={-1}`, state kept *outside* `BookDemoFormData` because it is not part of the form contract),
  - `safeParse` + an explicit message instead of a thrown `Error`,
  - success text taken from the server, and a "submit another" action rather than a form that disappears,
  - **no response-time promise**: "در طی 24 ساعت" is removed from both the form and the page, because that is a service commitment the business has not published (§11).
  - `bookDemoFormSchema` gained the optional `industry` field the demo form asks for and `core_db."Lead"` can store.

## §5 The data model change, and the migration that was actually applied

`core_db."Lead"` could not hold four things the pages and forms ask for. Before this phase nothing wrote to that table, so the change is additive and had to be justified by what it enables:

| Column | Why it exists | Verified by |
|---|---|---|
| `notes TEXT NULL` | the prospect's own words (demo "additional details", contact "message"). Without it the API would have to drop the text or disguise it as a module list | intake probe read-back |
| `jobTitle TEXT NULL` | the demo form asks for it | intake probe read-back |
| `timeline TEXT NULL` | the demo form asks for it | intake probe read-back |
| `name` → **NULLABLE** | a newsletter opt-in supplies only an address; the alternative was to manufacture a name | probe's `newsletterRowAcceptsNullName: true` |

**Read-only probe first** (`.tmp-p81-db-probe.cjs`, five SELECTs, no writes): `Lead` had **0 rows**, the only `Tenant.code` in the development database was `tenant-test-1`, and the last applied migration was `20261028140000_user_last_seen_at`.

**The migration** is `apps/api/prisma/core/migrations/20261029230000_lead_public_intake_notes/migration.sql` — four statements, all `ADD COLUMN … NULL` or `DROP NOT NULL`, no data movement. Applied to the development database with:

```
node node_modules/prisma/build/index.js migrate deploy --schema=prisma/core/schema.prisma
→ 73 migrations found … Applying migration `20261029230000_lead_public_intake_notes` … All migrations have been successfully applied.
```

**Post-migration re-measurement:** `name | nullable=YES`, and `notes`, `jobTitle`, `timeline` present; row count still **0**.

**One defect this probe caught that no unit test could have:** the generated Prisma client was stale (`prisma generate` had not been re-run after `name` became nullable), so the newsletter insert failed with *"Argument `tenant` is missing"* — exactly the shape error the stale client produces. Regenerating fixed it, and the probe now passes. This is why the probe verifies against a real database with the real client.

## §6 The honesty changes

**Pricing.** `(marketing)/pricing/page.tsx` was rebuilt. It no longer contains a single money figure, and it can no longer contain one by accident: the page reads amounts only from `apps/web/src/lib/public-pricing.ts`, where `PUBLIC_PRICING_ENABLED = false` and `PUBLIC_PRICING_TIERS = []` until a verified price list is supplied. What it states instead is what is decided and verifiable — the three commercial models (perpetual licence / subscription / hybrid) and three scope profiles whose "price" line reads *"پس از تعیین دامنه و بر اساس مدل تجاری انتخابی"* — plus one plain paragraph explaining **why** there is no number, and real `<Link>` calls to action where three dead `<button>`s used to be. The English FAQ promising a 20% discount, a 14-day full-access trial and card/wire acceptance is gone.

*(The removed page is recoverable: `git show ec2a64a6f55762e963450882550f2e4fc3277242`)*

**Contact.** `(marketing)/contact/page.tsx` now renders each direct channel **only when the operator has configured it** (`NEXT_PUBLIC_CONTACT_EMAIL` / `_PHONE` / `_HOURS`). With none set it says so and points at the form, instead of publishing `hello@aria.ai` and a fiction telephone number.

**The gate that keeps it that way.** `apps/web/src/components/marketing/__tests__/PublicPricingHonesty.spec.ts` scans the five public-content sources (**comments stripped first**, so the explanations of the removed text do not themselves fail the scan) and fails on a money literal, a price cadence, a grouped or decimal amount, and on `تضمین SLA` / `نامحدود` / `رایگان` / any percentage / `trial` / an "در طی N ساعت" promise; it also fails if the contact page invents a channel, if the pricing page contains a `<button>` or a `price:` literal, if a public intake handler logs a submission or answers `success: true`, and if pricing is disabled while a tier exists.

## §7 The duplicate `/` route

`app/(marketing)/page.tsx` was **deleted** (blob `303f6323378b36c9fd9d0571e5b25ad807f4cf98`, `git show` restores it). It never rendered: the build resolves `/` from `app/page.tsx`, as PHASE 8.0 §5 D5 measured, and the root page is the one that renders `Header`/`Footer` (the `(marketing)` copy returns a bare fragment and had no layout). The user-visible behaviour of `/` is therefore unchanged, the latent conflict is gone, and `next build` now has nothing to reconcile. The remaining `(marketing)` pages keep using `PublicLayout`, which is what they already did.

## §8 Verification

Every line below is a command that was run and its measured result. Nothing in this phase is claimed as verified that was not executed.

| # | Check | Command | Result |
|---|---|---|---|
| 1 | API intake unit tests | `jest --runInBand lead` (apps/api) | **2 suites, 16 tests PASS** |
| 2 | API rate-limit tests incl. the new `public-lead` class | `jest --runInBand lead rate-limit` | **3 suites, 21 tests PASS** |
| 3 | API architecture gates | `jest --runInBand architecture-boundaries runtime-policy prisma-drift-guard docker-artifact-guard` | **4 suites, 87 tests PASS** — the new module and its registration in two composition roots conform to the datasource policy and the composition-root rules |
| 4 | API type-check | `tsc --noEmit -p tsconfig.json` | **exit 0** (35 s) |
| 5 | Web type-check | `tsc --noEmit -p tsconfig.json` | **exit 0** (16 s) |
| 6 | Web honesty gate + intake helper | `jest --runInBand PublicPricingHonesty lead-intake` | **2 suites, 21 tests PASS** |
| 7 | Migration state before the change | `prisma migrate status --schema=prisma/core/schema.prisma` | "Database schema is up to date", 72 migrations, none pending |
| 8 | Migration applied | `prisma migrate deploy --schema=prisma/core/schema.prisma` | `20261029230000_lead_public_intake_notes` applied; 73 found |
| 9 | Schema re-measured after | read-only `information_schema` probe | `name nullable=YES`; `notes`, `jobTitle`, `timeline` present; **0 rows** |
| 10 | Storage path at the data layer | `.tmp-p81-intake-probe.cjs` (real `core_db`, real generated client) | `rowsBefore: 0`, `rowsAfter: 0`, `tableLeftAsFound: true`, `rowWritten` shows every field persisted, `dedupeWindowFoundIt: true`, `newsletterRowAcceptsNullName: true`, `removedRows: 2` |
| 11 | Web full suite | `jest --runInBand` (apps/web) | 3 failing suites, each attributed in §9 |
| 12 | API full suite | `jest --runInBand` (apps/api) | still running when this report was written: **89 suites PASS, 1 suite FAIL** (`hr-isolation.spec.ts`, attributed in §9) |
| 13 | Web production build | `next build` (apps/web) | recorded in §8.1 |

Three transient rows were written by the early, failing runs of probe #10 and removed by its startup cleanup (`step 1a: removed 3 row(s) left by an earlier probe run`); the table's measured count is 0 before and after, which is the state PHASE 8.0 found.

### §8.1 The production build

`next build` was executed through `.tmp-p81-gates.cjs`, which records the process **exit code** — the only thing that distinguishes "no output because it passed" from "no output because it is still running".

```
web next build: exit=0 in 121s
```

The emitted route table contains `○ /`, `○ /contact`, `○ /pricing`, `○ /request-demo`, `○ /sitemap.xml` and `ƒ /api/contact` (plus the rest of the application, earlier in the table). This is the check that closes PHASE 8.0 **D5**: before this phase two files resolved to `/`, and the build now has exactly one with no conflict to reconcile — and it is the first build that has ever compiled the rebuilt pricing page, the two pages that now render real forms, and the three rewritten route handlers.

## §9 Failures measured, and where each one comes from

PHASE 8.1 did not make these pass and did not make them fail. Each is attributed by evidence rather than by assurance.

**`apps/api/src/modules/hr/hr-isolation.spec.ts`** — fails at line 992 on `/imports:\s*\[[^\]]*PlatformEntitlementModule\s*,?\s*\]/`. At `HEAD` that file has `PlatformEntitlementModule` as the **last** entry of `imports` (verified with `git show HEAD:apps/api/src/modules/hr/hr.module.ts`), so the pattern matches there; the **working tree** (` M apps/api/src/modules/hr/hr.module.ts`, uncommitted) appends `InboxSourceModule` with a comment after it, so the pattern cannot match. PHASE 8.1 touched no file under `apps/api/src/modules/hr/`.

**`apps/web` — `src/lib/__tests__/hr-api.spec.ts`, `src/components/hr/__tests__/HrTrafficReportView.spec.tsx`, `src/components/hr/__tests__/HrAttendanceView.spec.tsx`** — the first fails because it asserts that `hrApi` exports nothing matching `/approve|reject|balance|duration|entitlement/i`, while the working tree exports `fetchMyHrLeaveBalance`; `git show HEAD:apps/web/src/lib/hr-api.ts` does **not** contain that symbol, and both `hr-api.ts` and its spec are modified in the working tree. All three are the in-flight HR work; PHASE 8.1 touched none of those files.

**Consistency check for both:** `git status --porcelain` over the PHASE 8.1 file set lists only the files in §12. Every failing suite's source is modified in the working tree and unmodified by this phase.

**Status of the full API suite when this report was written:** 89 suites PASS / 1 suite FAIL (the one above), with the run still in progress. The two suites that matter to this phase — `src/lead/**` and `src/common/rate-limit.middleware.spec.ts` — pass, as do all four architecture/policy gates.

## §10 What this phase deliberately did not do

- **No ROI calculator, no solution configurator, no pricing engine, no commercial documents, no sales dashboard.** Those are 8.2–8.5, and each needs either a verified price list or a business rule that does not exist yet. What the pricing page states today is scope, not money.
- **No email and no calendar booking.** The route handlers store the lead; they do not send a confirmation, and nothing claims a booking. The API's `MeetingService` and `Meeting.meetingLink` are where a scheduling integration will attach.
- **No English locale and no language switcher.** Only `fa`/RTL exists; a switcher over a single locale is the kind of fiction this phase removes.
- **No deployment.** The running containers still serve the previous image. `PUBLIC_LEAD_TENANT_CODE` and `INTERNAL_API_URL` must be set per environment and the images rebuilt before the live site behaves as this report describes.

## §11 Decisions the business must supply

1. **A verified price list**, or agreement that `/pricing` states scope only (the current state).
2. **The tenant that owns public leads in each environment** (`PUBLIC_LEAD_TENANT_CODE`). Development is set to `tenant-test-1`; rejection and staging are unset, so their intake correctly answers 503 rather than storing into the wrong tenant.
3. **Direct contact channels** (`NEXT_PUBLIC_CONTACT_EMAIL` / `_PHONE` / `_HOURS`), which `/contact` now renders only when set.
4. **Whether a response-time commitment exists.** The removed "در طی 24 ساعت" was never published as policy; if the business does commit to one, it belongs in a policy page, not inside a form.
5. **Who reads a lead.** The API stores it; nothing notifies anyone. Until 8.5 exists, a stored lead is visible only to someone who queries `core_db."Lead"`.

## §12 Files changed

**API (`apps/api`)** — added `src/lead/public-lead.controller.ts`, `src/lead/dto/create-public-lead.dto.ts`, `src/lead/public-lead.controller.spec.ts`; modified `src/lead/lead.service.ts`, `src/lead/lead.module.ts`, `src/common/rate-limit.middleware.ts` (+ its spec), `src/config/env.validation.ts`, `src/app.module.ts`, `src/core-app.module.ts`, `prisma/core/schema.prisma`, `.env.example`, `.env.local` (untracked; development value); added `prisma/core/migrations/20261029230000_lead_public_intake_notes/migration.sql`.

**Web (`apps/web`)** — added `src/lib/lead-intake.ts`, `src/lib/public-pricing.ts`, `src/lib/__tests__/lead-intake.spec.ts`, `src/components/marketing/__tests__/PublicPricingHonesty.spec.ts`; modified `src/app/api/book-demo/route.ts`, `src/app/api/contact/route.ts`, `src/app/api/subscribe/route.ts`, `src/components/forms/BookDemoForm.tsx`, `src/components/forms/ContactForm.tsx`, `src/lib/validation.ts`, `src/app/(marketing)/request-demo/page.tsx`, `src/app/(marketing)/contact/page.tsx`, `src/app/(marketing)/pricing/page.tsx`, `.env.example`; **deleted** `src/app/(marketing)/page.tsx` (recoverable: blob `303f6323378b36c9fd9d0571e5b25ad807f4cf98`).

**Repository root** — added `.tmp-p81-db-probe.cjs`, `.tmp-p81-intake-probe.cjs`, `.tmp-p81-gates.cjs` (one-phase evidence tools, the repository's existing `.tmp-*` convention), `docs/reports/PHASE-8.0-COMMERCIAL-WEBSITE-AUDIT.md` and this report.

**Not touched:** `ERP_Complete_v1.xml`, `docker-compose.yml`, `pm2.dev.config.js`, anything under `apps/api/src/modules/**`, `packages/**`, and every file the working tree had already modified for other phases.


