# Correspondence Signature — End-to-End Audit & Fixes

Date: 2026-11-02 · Branch: `ui-redesign` · No deploys, no destructive ops.

## Defects found (source-verified) → fixed

| # | Defect | Fix |
|---|---|---|
| 1 | Drawing modal closed immediately — upload promise was swallowed; UI implied "saved" before server confirmed | `onUpload` is now `Promise<void>`; modal stays open with a saving state and Persian error on failure; `handleUploadSignature` rethrows so the caller can distinguish success |
| 2 | `PrintLetterView` rendered only a «مهر و امضاء» placeholder — the real image never entered the letter | New `signatureUrl` prop renders the actual stored image above the signature line (fixed 56px height, object-contain); `CorrLetterView` resolves it via the letter-scoped endpoint when print opens |
| 3 | `Letter.signatureId @unique` blocked reusing a profile signature on a second letter | `@unique` dropped in both schemas; additive migration `20261102090000_letter_signature_reusable` drops `Letter_signatureId_key` |
| 4 | `remove()` deleted signatures with no reference check → `ON DELETE SET NULL` silently stripped sent letters | `remove()` now refuses with «این امضا در نامه‌ای استفاده شده و قابل حذف نیست» when any letter references the row |
| 5 | Signature policy reused the 10 MB / multi-format attachment allowlist while UI documented 2 MB | Dedicated policy: PNG/JPEG only, **2 MB**, client `mimetype` ignored — magic-byte sniffing (`89 50 4E 47` / `FF D8 FF`); stored mime = detected type |
| 6 | Recipients could not see a letter's signature (owner-only `/signatures/:id/download`) | New `GET /correspondence/letters/:letterId/signature` — resolves under the SAME `visiblePredicateFor` edge as the letter itself; returns short-lived URL or `null`; storageKey never leaves |
| 7 | «امضای دیجیتال» overstated a drawn PNG | Relabeled «امضای ترسیمی» (honest term — not a certificate-backed e-signature) |

## Files changed

API: `correspondence-signature.service.ts`, `correspondence.controller.ts`, `prisma/correspondence/schema.prisma`, `prisma/core/schema.prisma`, `prisma/correspondence/migrations/20261102090000_letter_signature_reusable/migration.sql` (additive — drops only the unique index, keeps all rows and the FK).
Web: `ComposerBody.tsx` (SignatureCard), `CorrNewLetterView.tsx`, `PrintLetterView.tsx`, `CorrLetterView.tsx`, `lib/correspondence-api.ts`.

## Verified

- Web `tsc --noEmit` PASS · API `tsc --noEmit` PASS · eslint/prettier clean.
- Web jest correspondence suites: **58/58 PASS**.
- API jest not runnable locally (known NestJS-ESM baseline — same as all suites importing `@nestjs/common`).
- NOT VERIFIED: live browser draw→print→PDF round trip, MinIO round trip, two-letter reuse against a migrated DB (migration not applied locally), recipient-vs-stranger authorization at HTTP level, SHA-256 comparison. These need the running stack + a migrated correspondence_db.
