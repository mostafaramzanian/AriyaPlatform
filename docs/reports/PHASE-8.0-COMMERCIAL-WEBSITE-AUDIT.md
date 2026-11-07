# PHASE 8.0 — COMMERCIAL WEBSITE AUDIT

**Date:** 2026-10-29
**Branch:** `ui-redesign`
**HEAD at inspection:** `6ebdb4c`
**Mode:** read-only. No file was modified, no database write, no service restart, while producing this audit.
**Scope:** the public/commercial surface of `apps/web` and the platform capabilities it depends on, measured against the master specification for turning Aria into an enterprise product website (product presentation, module catalog, pricing, ROI, commercial documents, lead management, administration).

---

## §1 The supplied artifact is not the repository

The prompt that commissioned this phase assumes the project arrives **as an XML file**. Two things are true here, and they matter for how the work is done:

| Artifact | What it actually is |
|---|---|
| `E:\Ariya-Dev\ERP_Complete_v1.xml` (33,758,244 bytes) | A **Repomix** pack: `<repomix>` root, "a subset of the codebase, containing files not matching ignore patterns", `node_modules/dist/build/.next/.env/*.sql/*.log` excluded, *"Security check has been disabled"*, and its own footer says **Generated: July 29, 2026**. |
| `E:\Ariya-Dev` | The **real monorepo**: sources dated 2026-10-14, the newest phase report dated 2026-10-29, 1197 uncommitted entries on `ui-redesign`. |

**Consequence, stated so it is never rediscovered:** the repository is authoritative and the XML is a three-month-old, incomplete image of it. Any implementation that trusts the XML alone would be editing a snapshot that no longer exists.

## §2 Stack (inspected, not assumed)

- npm workspaces monorepo: `apps/web`, `apps/api`, `packages/{config,types,utils}` (root `package.json`).
- **Web:** Next.js 16.4 App Router, React 18, Tailwind 4, Radix primitives, `zod` + `react-hook-form`, `framer-motion`, self-hosted Vazirmatn (`apps/web/src/app/layout.tsx:94` → `<html lang="fa" dir="rtl">`).
- **API:** NestJS 12 + Prisma 5.22, **nine databases** under nine `DATABASE_URL`s (`core_db`, `cms`, `observability`, `correspondence`, `hr_db`, `commerce_db`, `production_db`, `finance_db`, `inventory_db`).
- **Gates that any change must satisfy:** `test:architecture` (`src/architecture-boundaries.spec.ts`, 831 lines, 31 rules), `test:policy` + `arch:policy` (runtime→datasource policy projection), `prisma:verify:enums`, `docker:verify:artifacts`, plus Jest in both workspaces and `tsc --noEmit`.

## §3 What already exists on the public site

A `(marketing)` route group is **already present and servable**: `about`, `ai-agents`, `ai-platform`, `architecture`, `blog` + `blog/[slug]`, `contact`, `integrations`, `pricing`, `product`, `request-demo`, `resources`; with `PublicLayout`, `Header`, `Footer`, `AriaHero`, `PageSections`, `components/seo/JsonLd.tsx`, `lib/seo.ts` (organisation + software-application JSON-LD), `app/sitemap.xml/route.ts`, `public/robots.txt`.

Backend side, the platform already has **`apps/api/src/lead/`** (`LeadService`, `LeadModule`) and **`apps/api/src/meeting/`** (`MeetingService`, `MeetingModule`), with Prisma models `Lead` and `Meeting` in `prisma/core/schema.prisma:511,538` and tables in `prisma/core/migrations/20260822122753_core_baseline/migration.sql:110,129`.

## §4 Capability classification

Classified with the vocabulary the specification asks for — *implemented*, *incomplete*, *presentational only*, *present but disconnected*, *missing*.

| Capability | Classification | Evidence |
|---|---|---|
| 13 public pages + sitemap + static robots + JSON-LD | **Implemented** | route tree, `.next/server/app/*.html` |
| Public lead capture (demo/contact/newsletter) | **Present but disconnected** | see §5 D2/D3 |
| `LeadService` / `MeetingService` | **Present but disconnected** | no `@Controller('lead'\|'meeting')` exists; `LeadModule`/`MeetingModule` absent from `app.module.ts` and `core-app.module.ts` |
| Rate limiting for public writes | **Incomplete** | `common/rate-limit.middleware.ts` covers `/auth/*` only |
| Public pricing | **Presentational only, and untrue** | see §5 D1 |
| ROI calculator | **Missing** | no route, no module, no function |
| Solution configurator | **Missing** | — |
| Server-side pricing engine | **Missing** | — |
| Estimates / proposals / pro-forma / final invoice / PDF | **Missing** | no PDF dependency in either workspace |
| Sales/lead administration UI | **Missing** | no `admin/leads`; `admin/modules`, `admin/blog` exist for CMS |
| i18n (English) | **Missing** | `lib/i18n.ts` exists, `dir="rtl" lang="fa"` only; no locale routing |
| Marketing analytics | **Incomplete** | `NEXT_PUBLIC_GOOGLE_ANALYTICS_ID` / `CLARITY_ID` declared, no provider mounted |

## §5 Defects, with the measurement that found each

**D1 — the public price list is fabricated, and the page's FAQ states commercial policy that does not exist.**
`apps/web/src/app/(marketing)/pricing/page.tsx` rendered `price: 99` / `price: 299` and printed them as `${plan.price}` + `/month` (lines 21–77), "کاربران نامحدود", "تمام ماژول‌ها", "تضمین SLA", plus an **English** FAQ promising a 20% annual discount, a 14-day free trial "with full access to all features", and acceptance of "all major credit cards, bank transfers, and wire transfers". Its three CTAs were bare `<button>` elements — the file contains no `onClick`, no `onSubmit`, no `action=`, no `fetch` (verified by scan), so they did nothing.

**D2 — the forms discard what a visitor types.**
`(marketing)/request-demo/page.tsx` contained a `<form>` whose inputs had **zero `name` attributes**, no `action` and no handler; `(marketing)/contact/page.tsx` had two `name` attributes and the same missing wiring. The browser therefore dropped every submission while the page gave no feedback at all.

**D3 — the API handlers that the (unused) real forms post to were stubs.**
`app/api/book-demo/route.ts`, `app/api/contact/route.ts`, `app/api/subscribe/route.ts` each parsed with zod and then `console.log`ged the payload under `// TODO:` comments, answering `{ success: true }` with messages like *"Demo request received. We will contact you shortly."* and *"Subscribed successfully. Check your email for confirmation."* A success envelope with no storage and no email is a false statement to a customer.

**D4 — the existing lead capability could not be reached over HTTP.**
`LeadModule` was imported by **no** composition root (`grep 'Lead|Meeting' app.module.ts` → only `CalendarModule`), and no controller declares `lead` or `meeting` among the 55 `@Controller(...)` paths in the API. `LeadService.tenantId()` additionally derives its tenant from `RequestContextService`, which a session-less public request does not populate — so even a controller would have refused.

**D5 — two files resolved to `/`.**
`app/page.tsx` and `app/(marketing)/page.tsx` both map to `/`. The build output resolves the served page from `app/page.tsx` (`.next/server/app/index.meta` → `routeCache.owner.sourceRoute: "/page"`, and the built `index.html` carries the `AriaHero` marker, which only the root page imports), so the `(marketing)` homepage — the more complete copy — was **shadowed and unreachable**.

**D6 — the contact page published channels the organisation does not own.**
`hello@aria.ai` and `+1 (234) 567-890` (line 52–56). One is a placeholder address on a domain nothing here controls; the other is a reserved-for-fiction North American number. A visitor who calls it reaches nobody.

**D7 — positioning.** The public identity is "آریا | **پلتفرم هوش سازمانی**" with `ai-agents`/`ai-platform` pages, while the product itself is a nine-database ERP. Whether "Aria ERP" replaces or wraps the existing identity is a **business decision**, and the specification's own preservation rule forbids making it silently.

## §6 Blockers that only the business can clear

1. A **verified price list** (or an explicit decision to publish none). 2. **Legal entity data** (registered name, address, national/economic identifiers) — inventing these is forbidden by the specification. 3. The **tax and invoicing regime** for pro-forma and final invoices, and therefore the integration boundary for a government tax system. 4. **Currency** policy (rial / toman / other) and rounding. 5. The **release status of each module** (available / by configuration / in development), which the specification requires as a published label. 6. Whether an **English** experience is wanted at all. 7. Whether a **response-time commitment** (the removed "24 hours") exists.

## §7 The phase program this audit opens

| Phase | Content |
|---|---|
| 8.1 | Stabilise and make the public surface honest: remove fabricated pricing and claims, make lead capture real end to end, resolve the duplicate `/`, unify layouts |
| 8.2 | Server-side pricing engine (configurable rules, decimal money, price snapshots, financial tests) |
| 8.3 | ROI calculator (pure testable functions, three scenarios, payback, accessible output) |
| 8.4 | Estimates → proposals → pro-forma invoices with numbering, versioning, approval, PDF |
| 8.5 | Lead/sales administration with server-enforced authorisation |
| 8.6 | SEO, accessibility, performance, documentation |

## §8 Corrections the master prompt itself needs

1. **Say that the XML is a stale Repomix snapshot and the repository is authoritative.** Otherwise the receiving tool implements against a July image.
2. **Require reading `ARCHITECTURE.md` and running `test:architecture` / `arch:policy` before adding an API module.** This repository rejects non-conforming modules; a tool that does not know that will be surprised at the end instead of the start.
3. **State that the default experience is Persian/RTL** and that a language switcher must not be added unless an English locale genuinely exists.
4. **Make honesty executable, not aspirational:** ask for a source-scanning test (this repository already has the pattern in `CommerceFinalHonesty.spec.tsx`) that fails a build when an unverified figure or claim appears.
5. **Give a verdict for a duplicate route** ("choose one, redirect or delete the other, never add a third").

