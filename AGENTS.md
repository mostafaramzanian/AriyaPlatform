# AGENTS.md — Aria Business Platform

Primary development guidance for human developers and AI coding agents working in this repository.

## Product

آریا | Aria — پلتفرم یکپارچه کسب‌وکار (integrated business platform, not ERP-only).

## Mandatory rules

### 1. Persian UX writing (mandatory)

**All user-facing Persian text must comply with
[`docs/standards/ARIA-PERSIAN-UX-WRITING-STANDARD.md`](docs/standards/ARIA-PERSIAN-UX-WRITING-STANDARD.md).**

This applies to new features, changed pages, new forms, status labels, error/success messages,
notifications, emails, reports, printable documents, and public website content.

- Approved terminology, status vocabulary, message templates, and the review checklist live in the
  standard — consult it before writing Persian UI copy.
- Do not introduce loan spellings (داشبورد، لاگین، آپلود، …). Use approved equivalents.
- Never change backend enums, API contracts, or technical identifiers to match Persian labels —
  the standard governs presentation language only.
- A lightweight guard exists: `node scripts/check-persian-ux.cjs` (add `--strict` to fail on hits).
  Exempt a line only with `// ux-copy:allow <reason>`.

### 2. Architecture and security

- Tenant isolation, RBAC, and server-side authorization are non-negotiable. Never weaken them to
  simplify UI work.
- No fabricated features: every visible control must be backed by a real API contract.
- Never commit secrets, tokens, storage keys, or credentials.
- Follow `docs/ADR/` for binding architectural decisions and `docs/reports/` for completed work.

### 3. Scope discipline

- Do not modify unrelated modules while executing a task.
- Do not delete or weaken existing tests.
- Do not invent SLA/department/pricing claims the backend does not support.

## Structure

- `apps/web` — Next.js frontend. `apps/web/AGENTS.md` holds tool-managed Next.js rules; do not
  duplicate this file's content there.
- `apps/api` — NestJS backend (Prisma, PostgreSQL).
- `scripts/` — repo tooling, including `check-persian-ux.cjs`.
- `docs/standards/` — permanent standards (language, and future additions).
- `docs/reports/` — per-task verification reports.

## Definition of Done (excerpt)

Before a feature is considered complete:

1. All newly introduced or modified Persian user-facing text is reviewed against the Aria Persian
   UX Writing Standard (checklist in §14 of that document).
2. Relevant tests, type checks, and format checks pass.
3. Verification claims in the report distinguish source-verified, unit-tested, HTTP-verified, and
   browser-verified work.

## Verification notes

- Financial unit suites: `npm run test --workspace=apps/api -- --runInBand --testPathPatterns=modules/financial`
  and `npm run test --workspace=apps/web -- --runInBand --testPathPatterns=components/financial/__tests__`.
- On Windows, do not run the API's cleanup-based `npm run build` against a running PM2 service:
  `prebuild` removes `dist` and `src/generated`, but loaded Prisma DLLs can cause `EPERM` after
  partially removing output. For a non-destructive type check use
  `node node_modules/typescript/bin/tsc --noEmit --incremental false -p apps/api/tsconfig.build.json`
  from the repository root; schedule runtime rebuilds separately. Unit/browser checks must not
  migrate, seed, reset, or clean up the live financial database.
- Name `CoreSelect` with `ariaLabelledBy` on a separate visible label element; do not wrap its
  option list in an HTML `label`. Clicking an option otherwise implicitly activates the trigger
  again and reopens the menu. The financial register regression test covers this behavior.
