# PHASE PASSWORD-RESET-CODE — «فراموشی رمز عبور» با کد شش‌رقمی در ایمیل

**Status:** DONE (API + web + migration + live-verified end to end through Mailpit)
**Endpoints:** `POST /api/v1/auth/forgot-password`, `POST /api/v1/auth/reset-password`
**Screens:** `/forgot-password`, `/reset-password` (both in the `(auth)` group)

---

## 1. The requirement

«در پلتفرم می‌خوام فراموشی رمز عبور هم ایجاد کنی و از طریق ایمیل کدی برای فراموشی رمز عبور
فرستاده بشه» — a user who cannot sign in must be able to ask for a CODE by email and set a new
password with it.

## 2. What existed, and why it did not work

The API already had the routes, the DTOs, the `PasswordReset` table and `EmailService`. Three
things were missing or wrong:

1. **No mail was ever sent.** `requestPasswordReset` published `auth.password.reset.requested`
   on the RabbitMQ `domain_events` exchange and stopped there. **No consumer exists for that
   event** — the flow's whole purpose depended on a subscriber nobody had written, and the
   broker is optional (`RABBITMQ_URL` can be unset), so even a future consumer would have been
   an unreliable delivery path for a credential.
2. **`EmailService` was never provided in any module.** It was defined, imported nowhere, and
   therefore impossible to inject — which is the structural half of the same defect.
3. **The credential was a LINK TOKEN, not a code.** The user's requirement is a code; a 48-hex
   token in a URL is a different product (and a different threat model: it is copied, logged and
   pasted, and it never expires as quickly).

## 3. The contract now

### 3.1 `POST /auth/forgot-password` — request a code

Body `{ email }`. **Always `200 { data: true }`** for a well-formed address: whether the account
exists, whether a code was issued and whether the mail could be delivered are all invisible to
the caller. An anonymous endpoint that touches a mailbox must not answer "which addresses are
registered".

What happens, in order:

1. the account is resolved quietly (an unknown address stops here);
2. **cooldown**: a code issued less than 60s ago is NOT replaced — the first code stays valid, so
   a double click cannot invalidate what the user is about to type;
3. every other live code for the account is retired (`used: true`), so **at most one code can
   ever work**;
4. a fresh **six-digit** code is generated (`crypto.randomInt`, uniform, leading zeros kept) and
   stored as a digest — see 3.3;
5. the email is sent (`EmailService`), and a delivery failure is **recorded, not thrown**.

### 3.2 `POST /auth/reset-password` — spend the code

Body `{ email, code, newPassword }` — validated as `@IsEmail()`, `@Matches(/^\d{6}$/)`,
`@MinLength(8)`.

The email is part of the body because the code is looked up **under the account**: a six-digit
value cannot identify a row on its own (two accounts can receive the same digits), so the address
is the key and the code is the proof.

The order of the checks *is* the security story:

| # | Check | On refusal |
| - | ----- | ---------- |
| 1 | resolve the account | identical sentence as a wrong code (`unknown_account` in the audit) |
| 2 | load the account's live row | identical sentence (`no_live_code`) |
| 3 | expiry (10 minutes) | identical sentence (`code_expired`) |
| 4 | attempts < 5 | identical sentence (`code_attempt_cap_reached`) |
| 5 | digest comparison | miss → `attempts + 1`, and the row is **burned** on the fifth (`invalid_code` / `code_burned_after_attempt_cap`) |
| 6 | success | rehash bcrypt(12), mark used, revoke every refresh token, bump `tokenVersion` |

Every refusal is the SAME sentence (`Invalid or expired reset code`); the operator-facing detail
lives in the audit `reason`. A message that distinguished wrong/expired/used would turn the
endpoint into an oracle for which codes are close.

Step 6 is what makes a reset END every existing session — including one an attacker holds.

### 3.3 Why a six-digit code is defensible here

| Rule | Where | Why |
| ---- | ----- | --- |
| **10-minute lifetime** | `PASSWORD_RESET_CODE_TTL_MINUTES` | a code is transcribed from a mailbox; the window only has to fit a person, and a short window is the cheapest defence against a leaked code |
| **5 attempts, then the row is burned** | `MAX_PASSWORD_RESET_ATTEMPTS` | ~1 in 200,000 per issued code for an online guesser, and the attack must restart |
| **60s per-account cooldown** | `PASSWORD_RESET_REQUEST_COOLDOWN_SECONDS` | one live code per account; a double submit cannot void it |
| **Per-IP rate limit** | `RateLimitMiddleware` (already covered both routes) | 5 requests / 15 min; survives restarts and works across instances (Redis) |
| **Salted digest** | `TokenHashService.hashPasswordResetCode(code, userId)` | binds the digest to the ACCOUNT, so two accounts with the same digits cannot collide on the unique column |
| **Process pepper** | `AUTH_CODE_PEPPER ?? JWT_SECRET` | 10^6 codes is nothing offline: the pepper is never in the database, so a leaked table is not a leaked code |

### 3.4 The event broker carries no credential

`auth.password.reset.requested` is still published — now with `{ userId, email, expiresAt, appUrl }`
and **no code**. A one-time secret must not sit in a queue that has no consumer.

## 4. Migration

`apps/api/prisma/core/migrations/20261018150000_password_reset_code/migration.sql`:

```sql
ALTER TABLE "PasswordReset" RENAME COLUMN "token" TO "codeHash";
ALTER TABLE "PasswordReset" ADD COLUMN "attempts" INTEGER NOT NULL DEFAULT 0;
```

The rename is honest rather than cosmetic: the column already held a SHA-256 digest, so no
plaintext value exists to migrate, and `attempts` is the counter the reset path needs. The Prisma
model documents both plus the "at most one live code" rule.

## 5. The web flow

| Screen | What it does |
| ------ | ------------ |
| `/login` | gains «رمز عبور را فراموش کرده‌اید؟» beside the submit button — a user who cannot sign in looks there first |
| `/forgot-password` | address → `POST /auth/forgot-password` → "check your inbox", the 10-minute lifetime, and «ارسال دوباره» |
| `/reset-password` | address (prefilled from `?email=`, still editable), the code, the new password and its confirmation |

Details that are deliberate:

- **the code field is ONE input**, not six boxes: it accepts paste and Persian numerals, and
  `resetPasswordWithCode` normalizes Persian → Latin digits BEFORE the request, because every
  screen renders Persian numerals while the wire contract is Latin;
- **the two things the form can validate are validated locally** (exactly six digits; the two
  password fields matching) — so a typo never spends one of the five server-side attempts;
- **the form never repeats the server's English sentence**: 429 becomes «چند دقیقه بعد دوباره
  تلاش کنید» and every other refusal becomes one Persian sentence that does not say whether the
  code was wrong, expired or used;
- **success says what changed**: the password changed AND every active session was closed, then
  offers the login page. The flow produces no session of its own.
- **one leaf module owns the digit rule** (`lib/digits.ts`): importing `toLatinDigits` from
  `calendar-api` would have closed the cycle `auth-api → calendar-api → core-http → auth-api`,
  which broke module initialization the moment a test loaded the real client. `calendar-api`
  re-exports both helpers, so no existing import site changed.

## 6. What is verified

**API (jest):**

- `auth.service.spec.ts` — 11 tests over the two methods: the stored value is a salted hash and
  never the code; the email carries the code in subject, HTML and text (plus the lifetime and the
  "ignore it if it wasn't you" line); the broker payload carries NO code; the previous live code
  is retired; the cooldown keeps a fresh code and a new one is issued after it; an unknown address
  answers the same and sends nothing; an SMTP failure keeps the request a 200 and is audited;
  wrong code counts an attempt; the fifth burns the row; a capped row is refused without
  comparing; expired and missing rows are refused; and **an unknown address produces the SAME
  message as a wrong code**.
- `token-hash.service.spec.ts` — 12 tests: six digits, numeric, leading zeros preserved, no
  repeats, deterministic digest, never the code, bound to the account, bound to the pepper, and
  the pepper fallback chain.
- `test/49s-closeout.e2e-spec.ts` (section F) — the indexed-lookup contract, rewritten for the
  code: the row holds the digest, and the same code cannot be spent twice.

**Web (jest):** `auth-api.spec.ts` (route, body, Latin normalization, status-carrying refusals),
`ForgotPasswordForm.spec.tsx` and `ResetPasswordForm.spec.tsx` (the claims in §5).

**Live, through Mailpit (real stack, web :13000 / API :13001, SMTP :11025) — a throwaway account,
never the seeded admin:** 17 of 17 checks passed on a process running this exact build. The code
was requested, **read back out of the mailbox** (`کد باز‌یابی رمز عبور: …`), and spent: the reset
returned 200, `POST /auth/login` with the NEW password returned an access token, the OLD password
returned 401, the same code could not be spent twice, the wrong code was refused, the unknown
address was answered identically and received no mail, a malformed code was rejected by validation
(422), the stored row held a 64-hex digest with `attempts = 0`, and the account was deleted
afterwards. Re-running the last two steps against the long-running dev server on :13001 confirmed
the flow there too.

**Operational note:** the `PasswordReset` migration renames a column, so a dev server started
BEFORE it must be restarted — a running Node process keeps the Prisma client it loaded at boot, and
the next reset write fails with a client validation error until it is restarted (`pm2 restart
ariya-api`). The build output's generated client is refreshed with
`npm run prisma:generate:core` + `npm run postbuild`.

## 7. Non-goals (deliberate)

- **No reset LINK with a token in it.** The requirement is a code, and a link in an email is
  fetched by scanners and prefetchers before the human clicks it.
- **No SMS / authenticator second factor.** The platform has no SMS transport; inventing one here
  would be a second, unreviewed identity channel.
- **No account enumeration, ever** — not in the response, not in a different status code, not in a
  different message. `forgot-password` answers `200` and `reset-password` answers the same
  sentence for every refusal.
- **No "your password was changed" mail yet.** It is the natural companion of this phase (it is
  the signal a user needs if the reset was NOT theirs); it is stated here as a known gap rather
  than silently skipped.