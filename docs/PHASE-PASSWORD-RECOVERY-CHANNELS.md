# PHASE PASSWORD-RECOVERY-CHANNELS

The password-recovery screen is the approved "Enterprise Obsidian" redesign (`design-3` in
`.tmp-stitch13`), and it offers **two channels** for the reset code: the official email address, and
the mobile number on the account. This phase is what makes the second channel real.

## Why the screen needed backend work

The design draws a switcher, a notice that promises a ten-minute window, and a success state that
flips on its own. Every one of those was a claim with nothing behind it until this phase:

| What the design draws | What it now is |
| --- | --- |
| «ایمیل سازمانی / پیامک سازمانی» tabs | `LoginSurfaceRecoveryView.channels`, published by `GET /login-surface` from what the deployment can actually deliver |
| «اعتبار ۱۰ دقیقه» | `PASSWORD_RESET_CODE_TTL_MINUTES`, published as `codeTtlMinutes` |
| resend after a success | `PASSWORD_RESET_REQUEST_COOLDOWN_SECONDS`, published as `resendCooldownSeconds` and counted down by the form |
| the success state (`کد تأیید ارسال شد`) | the API's own answer, not a `setTimeout` |
| the compliance pill | `security.assurance` — the sentence composed from the **measured** transport |

## Contract

`POST /auth/forgot-password` and `POST /auth/reset-password` accept **exactly one** identifier:

```json
{ "email": "user@example.com" }          // the email channel — unchanged, still the default
{ "phone": "۰۹۱۲ ۳۴۵ ۶۷۸۹" }             // the mobile channel — Persian digits welcome
```

* the pair is resolved in `auth/dto/password-reset-identifier.ts` (one place, one set of 400s:
  "both" and "neither" are refused there, each field's *shape* is still the DTO's);
* the value is canonicalised by `common/phone-identity.ts` — `09123456789`, `9123456789`,
  `989123456789`, `00989123456789` and `+98 912 345 6789` are one number, in one tested place;
* `UsersService.findByPhone` narrows on the trailing four digits and lets that rule decide; **a number
  two accounts share matches neither**, because a reset code must not reach a mailbox that identifies
  two people;
* the refusals are the email path's refusals, word for word — an anonymous endpoint must not become an
  oracle for which numbers exist;
* one live code per **account** (the stored row is keyed on the user), so the cooldown spans both
  channels. The form prevents the dead end instead of hitting it: it holds its send button for the
  server's own cooldown.

`SmsService` is the process's one SMS seam. `SMS_GATEWAY_URL` is the switch; without it the channel is
not offered at all and the message is logged (the same fallback `EmailService` uses without SMTP), so
the flow stays completable locally. The gateway contract is documented in
`src/notifications/sms/sms.service.ts` and in `apps/api/.env.example`.

## Design fidelity, and three deliberate copy deviations

The card, its motion, the field, the notice, the CTA's states, the links and the pill follow `design-3`.
Three sentences differ on purpose, each recorded in `ForgotPasswordForm`'s header comment:

1. «شناسه پرسنلی» is not offered — this platform recovers by email or by the number on the account;
2. the mobile field says «ثبت‌شده در حساب», not «تاییدشده» — nothing here verifies a mobile number;
3. the notice names the platform's own security event log, not a «SIEM» the deployment may not run.

## Verification

* API: 369 suites / 5714 tests pass (1 suite / 13 tests skipped). The one red spec when this phase
  started was **not** ours:
  `employees.service.spec.ts` hard-coded the bucket `2026-10` in its `monthlyHires` fixture while the
  expectation reads the *current* month's slot, so it could only pass during October 2026. The fixture
  now derives the bucket from the same clock the service gap-fills from, so the test measures the code
  rather than the calendar.
* Web: 198 suites / 2813 tests pass, including the ten claims of `ForgotPasswordForm.spec.tsx`.
* Live (`.tmp-stitch13/recovery-probe.cjs`, `recovery-probe.json`, `shots/`): title, heading, subtitle,
  tabs, notice, CTA and links read from the running page at 320/375/768/1440 with **zero horizontal
  overflow**; `GET /login-surface` on this machine publishes `channels: ["email"]` because it has no
  gateway, and the tab row is therefore absent — the `both` pass of the same probe shows the two-tab
  state the API returns on an install where `SMS_GATEWAY_URL` is set.
* The second step (`/reset-password`) shares the shell and now draws the same dark field and gradient
  CTA; `reset-page-probe.cjs` checks both identifier shapes (`?email=`, `?phone=`) at 1440 and 375.