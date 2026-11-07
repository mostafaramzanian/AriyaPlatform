# ARIA — Public Website Strategic Refinement

Date: 2026-11-01
Branch: `ui-redesign` (existing; no commits made)
Scope: public marketing surface of `apps/web` only. Backend business logic, pricing behaviour, registration and all prior WIP untouched.

## 1. What this pass changed

### Positioning

The public site now consistently presents Aria as **«پلتفرم یکپارچه کسب‌وکار»** — an extensible business platform whose concrete value is managing operations, people, correspondence and reporting, with AI presented as a governed, extensible layer rather than the product's identity.

### Homepage (`src/app/page.tsx`, `AriaHero.tsx`)

- Hero rewritten from abstract «هوشِ عمل‌گرا» copy to: **مدیریت یکپارچهٔ عملیات، اطلاعات و فرآیندهای سازمان**, with a supporting line naming HR, correspondence and operational reporting and AI as an incremental capability.
- «چرا آریا» pillars replaced with four concrete capability cards — **مدیریت عملیات کسب‌وکار، سرمایهٔ انسانی، اطلاعات و مکاتبات، گزارش و تحلیل عملیات** — each linking to an anchored section of `/product` (`#commerce`, `#hr`, `#correspondence`, `#reporting`). Grid changed to `md:2 / lg:4` columns.
- Capabilities card explicitly states CRM and autonomous agents are **not** presented as ready features.
- Removed the stale «CRM» claim baked into the old pillar copy.

### Product page (`(marketing)/product/page.tsx`)

- Hero now names what the platform actually does instead of «هوش تجاری سازمانی».
- Eight module cards (`hr`, `correspondence`, `commerce`, `inventory`, `production`, `finance`, `reporting`, `information`) each state who uses them and — critically — the **limits** of the shipped scope (e.g. no payroll, no full accounting, no general report builder, no automated supply-chain optimisation, no comprehensive DMS versioning).
- Module cards carry `id` anchors so homepage cards deep-link.
- «Family» list reduced to three honest items: **CRM — under development, not verified release-ready; AI agents — under development; active scope per module depends on version/licence**.
- Evaluation section rewritten around a concrete, testable workflow (leave request → authorised decision → tracked status) instead of automation slogans.
- CTAs unified as «درخواست دموی سازمانی».

### AI pages (`ai-platform`, `ai-agents`) — rewritten earlier in this pass

- Claims of autonomous execution, continuous self-learning, guaranteed prediction and enterprise-wide automated decision-making removed.
- `ai-platform` states the verified fact: the provider registry currently implements **OpenAI text embeddings only**; provider config/connection-test exists in admin; a general assistant or autonomous agent is not a ready feature.
- `ai-agents` separates shipped workflow automation from model-based agents and marks the latter as a development path requiring bounded authority and human oversight.

### Architecture / Integrations / Resources — rewritten earlier in this pass

- Architecture page limited to what the code shows (modular core, identity/access, tenant scoping); no SOC 2 / HIPAA / GDPR / FedRAMP or certification claims.
- Integrations page no longer claims ready-made connectors, public GraphQL, multi-language SDKs, guaranteed webhook delivery or "5-minute" starts; it describes REST APIs and the actual n8n-based integration surface and states custom integrations are scoped per project.
- Resources page: removed the «50+ connectors», «2–4 week implementation», blanket training/support and certification statements from the FAQ.

### SEO (`src/lib/seo.ts`)

- Shared metadata/JSON-LD rewritten to the platform identity; unsupported superlatives removed.

### About (`(marketing)/about/page.tsx`)

- Mission reframed around a shared operational substrate (identity, access, workflow) with AI added gradually under governance — no invented history, team size, customers or awards.

### Footer (`src/components/common/Footer.tsx`)

- Removed «حریم خصوصی» and «شرایط استفاده» links that pointed at `/contact`. No legal documents are published; links pretending otherwise were worse than none. «درخواست دموی سازمانی» retained.

### Header/badge behaviour (prior operator requests, now test-pinned)

- Service badge renders **only on `/login`** (`StatusSlot` in `SiteHeader.tsx` checks `usePathname()`).
- Mobile drawer no longer carries its own «ورود» link; the bar's sign-in door remains.

## 2. Capability → claim evidence

| Claim now on site | Evidence |
| --- | --- |
| HR: personnel file, org structure, positions, attendance, leave, missions | `apps/web/src/app/home/hr/*`, `apps/api` HR modules |
| Correspondence: draft/register/send/refer/archive/search + attachments | `home/correspondence/*` |
| Commerce & purchasing: requests, receiving, returns (scoped) | `home/commerce/*`, `reporting/commerce/*` |
| Inventory: items, warehouses, stock, movements, transfers, counts | `home/inventory/*` |
| Product structure & change requests (BOM) | `home/production/*` — **not** full production planning |
| Check request & issuance | `home/financial/check-requests/*` — **not** a full ledger |
| Domain reports & KPIs | `home/reporting/*`, `home/kpis` — no general report builder claimed |
| Messaging, announcements, calendar | `home/messages`, `home/announcements`, `home/calendar` |
| OpenAI embeddings via provider registry | `apps/api` AI provider registry — text generation / other providers are stubs |
| REST APIs, n8n-based integration | `apps/api` integrations + `lib/integrations-api.ts` |
| CRM | **Marked "under development"** — not verified release-ready |

## 3. Verification actually run (2026-11-01, local)

| Check | Result |
| --- | --- |
| `npm run type-check` (`tsc --noEmit`, apps/web) | **PASS** (exit 0) |
| `npx jest` — full web suite | 2817/2822 pass; 5 failures analysed below |
| Focused suites (Header, AuthPageHeader, marketing-copy, public-site-skin, sitemap group) | **34/34 PASS** on rerun |
| `npx eslint` on edited files | **PASS** (clean, exit 0) |
| `npx prettier --check` on edited files | 4 files reformatted with `--write`; now clean |
| `npm run build` (next build, Turbopack) | **PASS** — 96 routes prerendered/registered, exit 0 |
| Live browser / API acceptance | **Not performed** — not claimed |

### Failure analysis

- `AuthPageHeader.spec.tsx` (4 tests): failed because `StatusSlot` now requires `pathname === '/login'`; fixed by mocking `usePathname → '/login'` in that spec. All pass after the mock.
- `Header.spec.tsx` (5 tests): pinned the previous behaviour (login link + badge inside the mobile drawer) which the operator explicitly asked to remove. Tests updated to assert the new approved contract (no drawer «ورود», badge absent on public pages, present on `/login`); session controls asserted in the bar cluster.
- `public-site-skin.spec.ts` (1 test): expected `0.170`; stylesheet holds prettier-normalised `0.17`. Expectation corrected.
- `HrLeaveReportDetailView.spec.tsx` (1 test): timeline mock left the panel in loading state under parallel run; **passed in isolated rerun** — flaky baseline in pre-existing WIP files, unrelated to this pass (files were already modified before this session).

## 4. Not done / remaining risks

- **CRM** is labelled "under development" everywhere; if it ships, product/nav copy should be revisited.
- No live browser acceptance, no Lighthouse, no API availability check performed — visual/responsive claims rest on the build plus component tests, not a rendered session.
- Persian typography reviewed in the strings touched; a full editorial sweep of every page was not repeated.
- Legal pages (`privacy`, `terms`) still do not exist and are no longer linked — they remain a content deliverable, not an engineering one.
- Contact page still shows no direct email/phone unless `NEXT_PUBLIC_CONTACT_*` env vars are set (by design).
