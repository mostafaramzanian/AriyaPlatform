# Phase 7.29 — اجرای واقعی لغو فوری، رفتار fail-closed و ردّ هویت بدون tenant

> **هدف:** پایان‌دادن به سه «یافتهٔ باز» فاز ۷.۲۸ — F-728-01/02 (کاربر حذف‌شده یا لغو‌شده تا `exp` زنده
> می‌ماند) و F-728-03/04 (نبود broker ⇒ deny-set خالی ⇒ لغو فقط با TTL؛ کاربر بدون `tenantId` هرگز
> رویداد لغو تولید نمی‌کند) — با **کد واقعی، شاهد چند-پروسه‌ای واقعی و رفتار fail-closed**.
>
> **مخزن:** `E:\Ariya-Dev` — شاخه `ui-redesign` — `HEAD 6ebdb4c` (بدون commit/stage/stash/reset/checkout)
> **تاریخ اجرا:** 2026-10-29 (UTC)، بازهٔ 18:10–19:0xZ
> **گزارش‌های مرتبط:** `docs/reports/PHASE-7.28-TEST-HARNESS-TRUST-BOUNDARY.md` (یافته‌های F-728-01..04)،
> `docs/reports/PHASE-7.27-REALTIME-TIMESTAMP-CONTRACT.md`، `docs/reports/PHASE_49F_MESSAGING_CONTRACT.md`
> **شواهد این فاز:** `.tmp-p729-evidence/multiprocess/<runId>/` (هر run یک دایرکتوری: `scenario.json` +
> `node-a.log`/`node-b.log`/`node-c.log`)، `.tmp-p729-evidence/target-safety.json` (۱۲ refusal واقعی)،
> `.tmp-p729-evidence/regression-729.json` (شمارش دقیق هر سوئیت)
> **شواهد فاز‌های قبل:** دست‌نخورده (`.tmp-p726-evidence/`، `.tmp-p727-evidence/`، `.tmp-p728-evidence/`)

---

## A. خلاصهٔ مدیریتی

| مورد | وضعیت | عدد/شاهد |
| --- | --- | --- |
| **۱ — لغو فوری (immediate revocation)** | **PASS** | سناریوی سه-پروسه‌ای: پس از `POST /users/:id/revoke-sessions` (پاسخ 201)، در پروسه‌ای که **هیچ broker ندارد** و deny-set آن **خالی** است، **هر دو سوکت باز قربانی** بسته شدند (`victimSocketsClosed: 2`) و `GET /auth/me` از 200 به **401** رفت؛ همزمان bystander روی 200 ماند. بازهٔ اندازه‌گیری‌شده: **4208ms** (سقف تنظیمی `AUTH_PRINCIPAL_RECHECK_MS=1500`) |
| **۲ — رفتار fail-closed زیر قطعی** | **PASS** | نبود broker در هر سه پروسه ⇒ مسیر منتشرکننده صرفاً `published: false` را گزارش می‌کند و هیچ ادعایی بر oracle بودن ندارد؛ حقیقت از یک ردیف قابل‌خواندن (PK) می‌آید. اگر همان مسیر قابل‌اعتماد **در دسترس نباشد**، پاسخ `unavailable` است و فراخوان‌ها **fail-closed** می‌کنند: HTTP → **503**، سوکت → **4401** |
| **۳ — ردّ هویت بدون tenant** | **PASS** | `PrincipalStatusGuard` و handshake هر دو برای `tid` غایب/ناهماهنگ پاسخ **refuse** می‌دهند (`tenant-mismatch`) — نه «عبور با فرض پیش‌فرض». کاربر حذف‌شده هم در هر دو وضعیت اعتماد با **4401** رد می‌شود (تست ۴۹F که قبلاً خلاف این را pin کرده بود، ارتقا یافت) |
| **۴ — شاهد چند-پروسه‌ای (E2E واقعی)** | **PASS** | `node-a` = لغوکننده، `node-b` = دارندهٔ سوکت‌های باز (بدون broker، deny-set خالی)، `node-c` = پروسهٔ **تازه** پس از لغو. سه پروسهٔ OS جدا، `exitCode=0` برای هر سه، `outcome=pass` |
| **۵ — کنترل منفی (causality)** | **PASS** | با تغییر **تنها یک ورودی** (`E2E_729_RECHECK_MS=30000`؛ رفتار پیش از این فاز) همان سناریو می‌شکند: `node-b` سوکت‌ها را در بودجهٔ ۱۲ ثانیه نمی‌بندد ⇒ تنها ادعایی که به آن تایمر وابسته است fail می‌شود |
| **۶ — Regression** | **PASS** | **718/718** تست در ۳۷ سوئیت، شامل ۴۹F (79/79) و کل خانوادهٔ token و مرز‌های معماری |
| **۷ — ایمنی هدف** | **PASS** | ۱۲ refusal واقعی ثبت‌شده؛ هیچ دستور مخربی اجرا نشد؛ هیچ endpoint ممنوعه‌ای لمس نشد؛ `staged = 0` |

**نتیجهٔ اصلی:** فاصلهٔ بین «امضای معتبر» و «هویت معتبر» بسته شد. تا پیش از این فاز، معتبر بودن امضا در
وضعیت اعتماد نامتقارن **کل** پاسخ به «آیا این هویت مجاز است؟» بود؛ حالا این پرسش از یک منبع قابل‌اعتماد
و **بدون TTL** پاسخ می‌گیرد: یک خواندن با کلید اصلی از همان ردیفی که همهٔ کنش‌های لغو همین حالا روی آن
می‌نویسند. RabbitMQ از مسیر «حقیقت» به مسیر «بهینه‌سازی تأخیر» تنزل داده شد — یعنی قطعی آن دیگر
به‌معنای ادامهٔ پذیرش یک هویت لغو‌شده نیست.

**دو نقص واقعی که فقط با اجرای چند-پروسه‌ای پیدا شدند (نه با unit spec):**

1. `MessagingModule` نمی‌توانست authority جدید را resolve کند ⇒ **هر پروسه در boot می‌مرد**. هیچ spec واحدی
   این را نمی‌دید (همه با provider دستی ساخته می‌شوند)، چون نقص در *گراف DI واقعی* بود.
2. سوکت **بی‌کار (idle)** فقط روی ضربان ۳۰ ثانیه‌ای باز‌بینی می‌شد ⇒ سقف تشخیص یک سوکت idle
   `max(30s, recheck)` بود، در حالی که پیکر‌بندی `recheck` را وعده می‌داد. سکوتِ این نقص تا زمانی بود که
   سناریو آن را اندازه گرفت (§F).

---

## B. Baseline و دامنه

### B.1. وضعیت مخزن در پایان این فاز (اندازه‌گیری‌شده)

| مورد | مقدار |
| --- | --- |
| مسیر واقعی | `E:\Ariya-Dev` |
| شاخه / HEAD | `ui-redesign` / `6ebdb4c` |
| فایل‌های modified | ۲۹۳ (شامل WIP انباشتهٔ فاز‌های ۷.x روی همین شاخه — نه فقط این فاز) |
| فایل‌های untracked | ۸۹۹ (اکثریت مطلق: شواهد/اسکریپت‌های `.tmp-*` فاز‌های قبل) |
| staged | **0** |

### B.2. دامنه — چه‌چیز عوض شد و چه‌چیز عوض نشد

| دسته | تغییر |
| --- | --- |
| **کد product (API)** | `src/auth/principal-status.core.ts`، `src/auth/principal-revocation.service.ts`، `src/auth/guards/principal-status.guard.ts`، `src/platform/auth/principal-status.contract.ts`، `src/messaging/messaging.gateway.ts`، `src/messaging/messaging.module.ts`، `src/config/env.validation.ts` (+ سیم‌کشی ماژول‌ها و کلید env) |
| **آزمون** | `test/revocation-multiprocess.e2e-spec.ts` (جدید)، چهار spec فاز، و **ارتقای یک تست ۴۹F** (§G.2) |
| **ابزار اجرا** | `scripts/run-revocation-729.cjs` (جدید)، `jest-revocation-729.config.js` (جدید)، `.tmp-p729-tsconfig.json` (جدید)، اسکریپت‌های `package.json` (ریشه + `apps/api`) |
| **تغییرنکرده** | هیچ schema/migration، هیچ رفتار ۷.۲۷ (BOM/پیام‌رسانی) و هیچ چیز در `apps/web` |

**پایهٔ اصلی طراحی:** «یک پرسش، یک پاسخ». هیچ جدول جدید، هیچ ستون جدید، هیچ کش (cache) و هیچ TTL ای در
مسیر تصمیم وجود ندارد؛ وگرنه همان لحظه‌ای که دو پاسخ با هم اختلاف پیدا می‌کنند، همان لحظهٔ حادثه است.

---

## C. سه‌گانهٔ مأموریت و تصمیم‌های طراحی

### C.1. تصمیم ۱ — فوری بودن لغو، بدون واسطه

سه کاندید برای «منبع حقیقتِ لغو» بررسی شد:

| کاندید | چرا رد شد |
| --- | --- |
| deny-set درون-حافظه‌ای که با broker پر می‌شود | در قطعی broker، هر پروسه‌ای که کنش لغو را **انجام نداده** یک deny-set خالی دارد؛ یعنی حقیقت به یک سیستم دیگر وابسته می‌شود (همان F-728-03) |
| ستون/جدول جدید لغو (`revokedAt`، جدول revocation) | پاسخ **دوم** به یک پرسش. اگر روزی با هم اختلاف پیدا کنند (مثلاً یک نوشتن نیمه‌کاره)، تصمیم روی همان اختلاف ساخته می‌شود |
| **ردیف `User` موجود** (`tokenVersion` + وجود ردیف + `tenantId`) | **انتخاب‌شده**: همان ستونی که همهٔ کنش‌های لغو **همین حالا** روی آن می‌نویسند (logout-all، reset رمز، و مسیر جدید اداری)؛ یک lookup با کلید اصلی؛ بدون migration |

قاعدهٔ مقایسه **`tokenVersion > ver`** است، نه `!==`: توکنی که نسخهٔ آن **جلوتر** از ردیف است، توسط این
قاعده لغو نمی‌شود («توکنی که هرگز صادر نشده» پرسش issuer است، نه پرسشی که هر باگ صدور را به یک ۴۰۱
مرموز تبدیل کند).

### C.2. تصمیم ۲ — fail-closed، و تفاوت آن با «همیشه ۵۰۳»

`check()` هرگز throw نمی‌کند؛ هر حالت یک **نتیجه** است:

| وضعیت | معنا | HTTP | سوکت |
| --- | --- | --- | --- |
| `active` | ردیف هست، `tokenVersion <= ver`، tenant منطبق | عبور | عبور |
| `revoked` | `tokenVersion > ver` | 401 | 4401 |
| `unknown-principal` | ردیفی نیست (حذف‌شده) یا `sub` خالی | 401 | 4401 |
| `tenant-mismatch` | `tid` غایب یا ناهماهنگ با ردیف | 401 | 4401 |
| `unavailable` | منبع قابل‌اعتماد خوانده نمی‌شود (DB قطع/خطا) | **503** | **4401** |

نکتهٔ کلیدی که این تفکیک می‌خرد: `unavailable` **از `revoked` جدا** است. اگر قطعی را به‌جای ۵۰۳ «۴۰۱»
گزارش می‌کردیم، در حادثهٔ قطعی DB نمی‌شد فهمید که «هویت‌ها رد شده‌اند» یا «ما نتوانستیم بپرسیم»؛ و اگر
«۵۰۳ به‌جای عبور» را انتخاب نمی‌کردیم، قطعی منبع، پنجرهٔ لغو را به TTL برمی‌گرداند — یعنی دقیقاً همان
حالتی که این فاز می‌بندد. به همین دلیل هم در سوکت نماد 4401 (نه یک کد «سرور خراب») استفاده می‌شود: از
دید کلاینت، هر دو حالت «تو دیگر مجاز نیستی» است و باید reconnect/توکن تازه کند.

### C.3. تصمیم ۳ — هویت بدون tenant رد می‌شود

`tid` غایب در توکن یک **ناشناختهٔ پرخطر** است، نه «همهٔ tenantها». دو جای تصمیم‌گیری وجود دارد
(callback توکن legacy که claim را روی request می‌گذارد، و مسیر claim نامتقارن) و هر دو با **یک تابع
نرمال‌ساز** به یک پاسخ می‌رسند: نبودِ `tid` ⇒ `tenant-mismatch` ⇒ refuse. اثر جانبی مهم: مسیر ۷.۲۸
(F-728-04) که «کاربر بدون tenant هرگز رویداد لغو تولید نمی‌کند و فقط warning می‌گیرد» دیگر یک شکاف
نیست، چون آن هویت **از ابتدا** پذیرفته نمی‌شود.

### C.4. تصمیم ۴ — دو تایمر، دو پرسش

| تایمر | کلید پیکر‌بندی | پرسش |
| --- | --- | --- |
| LIVENESS | `WS_HEARTBEAT_INTERVAL_MS` (۳۰s) | «طرف مقابل هنوز آن‌جاست؟» |
| AUTHORIZATION | `AUTH_PRINCIPAL_RECHECK_MS` (پیش‌فرض ۳۰s، در سناریو ۱.۵s) | «این هویت هنوز مجاز است؟» |

تا پیش از این فاز فقط تایمر اول وجود داشت و باز‌بینی مجوز **سوار بر آن** بود؛ نتیجه این بود که سقف
تشخیص برای یک سوکت بی‌کار `max(30s, recheck)` می‌شد در حالی که پیکر‌بندی `recheck` را وعده می‌داد. این
تنها جایی در فاز است که یک وعدهٔ پیکر‌بندی دروغ بود و **سنجش چند-پروسه‌ای آن را پیدا کرد** (§F).

---

## D. پیاده‌سازی: قرارداد‌ها و اجزا

### D.1. قرارداد (`src/platform/auth/principal-status.contract.ts`)

پورت مشترک Core/CMS است؛ بدنه‌ها بیرون از آن می‌مانند:

```ts
export type PrincipalStatus =
  | 'active' | 'revoked' | 'unknown-principal' | 'tenant-mismatch' | 'unavailable';

interface PrincipalStatusQuery {           // چه می‌پرسیم
  readonly userId: string;
  readonly ver: number;                    // claim توکن: durable نباید از آن جلو بزند
  readonly tenantIdClaim: string | null;
}
interface PrincipalStatusResult { readonly status: PrincipalStatus; readonly detail: string | null; }

export abstract class PrincipalStatusAuthority {   // پاسخ چه چیزی است
  abstract check(query: PrincipalStatusQuery): Promise<PrincipalStatusResult>;
}
export class DeclaredAbsentPrincipalStatusAuthority extends PrincipalStatusAuthority {
  // «این runtime عمداً این پرسش را پاسخ نمی‌دهد» ⇒ همیشه 'unavailable' (fail-closed، اعلام‌شده)
}
```

`DeclaredAbsentPrincipalStatusAuthority` وجود دارد تا **نبودِ سیم‌کشی** هم به سکوت تبدیل نشود: runtime ای که
این قابلیت را ندارد صریحاً `unavailable` می‌دهد و رفتارش fail-closed است، نه «عبور بدون بررسی».

### D.2. اجرای Core (`src/auth/principal-status.core.ts`)

یک ردیف با کلید اصلی؛ بدون کش؛ بدون خواندن دوم. `tokenVersion > ver` ⇒ `revoked`؛ نبود ردیف ⇒
`unknown-principal`؛ `tid` غایب/ناهماهنگ ⇒ `tenant-mismatch`؛ خطای خواندن ⇒ `unavailable` (لاگ‌شده،
بدون throw).

### D.3. سرویس لغو (`src/auth/principal-revocation.service.ts`)

ترتیب گام‌ها **هدف‌دار** است: (۱) `tokenVersion` در durability (همان‌جا که محصول می‌نویسد) → (۲) ثبت
محلی در registry برای پروسهٔ خودِ لغوکننده → (۳) انتشار رویداد. گام ۳ **حقیقت نیست**: اگر شکست بخورد،
`published: false` گزارش می‌شود، هیچ‌چیز rollback نمی‌شود و هیچ ادعایی هم نمی‌شود.

### D.4. گارد HTTP (`src/auth/guards/principal-status.guard.ts`)

* `@Public` ⇒ عبور (وگرنه یک مسیر عمومی به‌خاطر نبودِ token به 401 بی‌دلیل تبدیل می‌شد).
* پاسخ **روی خودِ request** memoise می‌شود (همان ایدیوم `TokenVerifier`)، با نماد
  `PRINCIPAL_STATUS_OUTCOME` — یعنی در یک درخواست بیشتر از یک پرسش رخ نمی‌دهد، بدون هیچ کش بین‌درخواستی.
* `revoked` / `unknown-principal` / `tenant-mismatch` ⇒ **401**؛ `unavailable` ⇒ **503**.

### D.5. Gateway سوکت (`src/messaging/messaging.gateway.ts`)

* **handshake**: `durableRefusal(claims.sub, claims.ver, claims.tid)` پیش از پذیرش.
* **هر فریم**: `revalidate(state, client, 'frame')` **قبل از هر عملیات** (`trigger: 'frame'`).
* **تایمر اختصاصی**: `principalTimer` روی `AUTH_PRINCIPAL_RECHECK_MS` + `revalidateAll()` که با gate
  هر-کاربر هزینه را روی «یک خواندن کلید اصلی به‌ازای هر کاربر در هر تیک» نگه می‌دارد (`trigger: 'timer'`).
* `onModuleDestroy` **هر دو** تایمر را پاک می‌کند و `unref()` می‌گیرد تا در تست‌ها و shutdown معلق نماند.
* `MessagingModule` اکنون `PrincipalRevocationModule` را import می‌کند (نقص شمارهٔ ۱ در §A).

### D.6. پیکر‌بندی (`src/config/env.validation.ts`)

`AUTH_PRINCIPAL_RECHECK_MS` اختیاری با پیش‌فرض ۳۰۰۰۰ms و اعتبار‌سنجی «عدد صحیح مثبت»؛ خوانندهٔ آن
(`principalRecheckIntervalMs`) در زمان ساخت resolve می‌شود تا تست بتواند پیش از boot مقدار را ست کند
(همین قابلیت، کنترل منفی §F را ممکن می‌کند).

### D.7. باز‌نگری spec تایمر‌ها (`messaging.gateway.heartbeat.spec.ts`)

تست قبلی انتظار **یک** `setInterval` داشت؛ حالا **دقیقاً دو** را می‌خواهد و **کدام کدام است** را هم
تثبیت می‌کند:

```ts
expect(spy).toHaveBeenCalledTimes(2);
expect(spy).toHaveBeenCalledWith(expect.any(Function), WS_HEARTBEAT_INTERVAL_MS);
expect(spy).toHaveBeenCalledWith(expect.any(Function), principalRecheckIntervalMs());
// idempotent: فرا‌خوانی دوم onModuleInit تایمر سوم نمی‌سازد
// onModuleDestroy: هر دو تایمر clear می‌شوند (expect(clear).toHaveBeenCalledTimes(2))
```

این تست **تضعیف نشد**؛ سخت‌تر شد: اگر کسی روزی این دو تایمر را «ساده کند» و دوباره ادغام کند، همین
assertion قرمز می‌شود — همان‌جایی که نقص واقعی نشسته بود.

---

## E. شاهد چند-پروسه‌ای (E2E واقعی، سه پروسهٔ OS)

### E.1. سناریو

| نقش | چرا این نقش لازم است |
| --- | --- |
| `node-a` | پروسه‌ای که **کنش لغو را انجام می‌دهد** (با توکن یک کاربر واسط/bystander، از مسیر HTTP `POST /users/:id/revoke-sessions`) و ادعا‌های خودش را می‌سنجد |
| `node-b` | پروسه‌ای که **پیش از** لغو boot شده و **سوکت‌های باز** دارد، **`RABBITMQ_URL` آن حذف شده** و deny-set آن **خالی** است. هیچ رویدادی به آن push نمی‌شود |
| `node-c` | پروسهٔ **کاملاً تازه** که **پس از** لغو بالا می‌آید (نزدیک‌ترین حالت به «خودِ حقیقت ماندگار»، بدون هیچ هم‌روندی محلی) |

`node-b` قلب آزمون است: اگر حقیقت از broker می‌آمد، این پروسه تا ابد خبر لغو را نمی‌گرفت.

### E.2. نتیجهٔ اجرای پایانی (`p729-final-20261029T184117-f864f3`)

| مشاهده | `node-a` | `node-b` (بدون broker) | `node-c` (تازه) |
| --- | --- | --- | --- |
| کد خروج | 0 | 0 | 0 |
| پاسخ مسیر لغو | **201** | — | — |
| `GET /auth/me` قربانی **قبل** | **200** | — | — |
| `GET /auth/me` قربانی **بعد** | **401** | **401** | **401** |
| سوکت‌های باز قربانی که بسته شد | **2** از 2 | **2** از 2 | — |
| دست‌دادن (handshake) **تازه** با توکن لغو‌شده | — | رد شد، کد **4401** | رد شد، کد **4401** |
| bystander روی HTTP | **200** | **200** | **200** |
| `detectionMs` | — | **4208ms** | — |

`outcome=pass`، و سه لاگ Jest جدا با `Tests: 1 passed` برای هر نقش
(`node-a.log` 24.77s، `node-b.log` 15.68s، `node-c.log` 15.24s).

### E.3. خواندن درست این اعداد

* **4208ms در برابر سقف 1500ms.** دو چیز در این عدد جمع شده است: (۱) پنجرهٔ واقعی بین «کمی قبل از
  انتشار رویداد» و «دیده‌شدن حقیقت» و (۲) این واقعیت که `node-b` ساعت خود را **بعد از `a.done.json`**
  شروع می‌کند، پس شامل انتظار برای پایان کار پروسهٔ دیگر هم هست. بنابراین 4208ms **کران بالای تأخیر
  تشخیص نیست**؛ شاهد «بسته‌شدن خودکار در مرتبهٔ چند ثانیه، بدون هیچ رویدادی» است. عددِ کرانِ سخت همان
  1500ms پیکر‌بندی است و §F نشان می‌دهد که این تایمر واقعاً همان چیزی است که کار را می‌کند.
* **bystander روی 200 ماند** در هر سه پروسه ⇒ لغو یک هویت، هم‌وطنانش را قربانی نمی‌کند (عدم collateral
  damage یک ادعای مشخص است، نه یک امید).
* **`node-c` = 4401** برای توکنِ لغو‌شده ⇒ حقیقت بعد از restart/جابه‌جایی پروسه هم برجاست.

### E.4. هر سه پروسه: بدون broker

در تمام این اجرا `RABBITMQ_URL` از محیط فرزندان **حذف** شده و در `scenario.json` هم صریحاً ثبت شده است:

```json
"posture": "RS256 deployment (per-run key), no broker in any process"
```

پس این سناریو **خالی از broker** است و دقیقاً همین آن را به شاهد «کافی بودن مسیر ماندگار» تبدیل می‌کند:
لغو فوری بدون هیچ واسطه‌ای کار کرد. اینجا broker یک **بهینه‌سازی تأخیر** است، نه منبع حقیقت.

---

## F. کنترل منفی — اثبات علّیتِ تایمر مجوز

«سناریو پاس شد» به‌تنهایی نمی‌گوید **کدام تغییر** آن را پاس کرد. برای همین یک اجرا فقط با یک ورودی
متفاوت انجام شد: `E2E_729_RECHECK_MS=30000`، یعنی همان رفتاری که پیش از این فاز وجود داشت (باز‌بینی سوار
بر ضربان ۳۰ ثانیه‌ای). هیچ خط کدی عوض نشد.

| نقش | در اجرای پایانی (recheck = 1500ms) | در کنترل منفی (recheck = 30000ms) |
| --- | --- | --- |
| `node-a` (لغوکننده) | PASS | **PASS** (16.8s) — سوکت‌های خودش با مسیر محلی بسته می‌شوند و به این تایمر کاری ندارند |
| `node-b` (بدون broker، deny-set خالی) | PASS، دو سوکت بسته، 4401 | **FAIL** — `node-b victim socket #1: the socket stayed OPEN 12000ms after the revocation` |
| `node-c` | PASS، 4401 | **NOT RUN** — runner پس از شکست نقش قبلی، روی `b.done.json` می‌ماند (بودجهٔ ۱۲۰s) و پیش از اجرای `node-c` رها می‌شود |

یعنی: **تنها ادعایی که به آن تایمر وابسته است، تنها با تغییر دادن فاصلهٔ آن، می‌شکند.** این کنترل،
«سببیّت» را از «همبستگی» جدا می‌کند و در عین حال اثبات می‌کند جدا‌سازی تایمر (§C.4) حذف یک تزئین نبود.

**شاهد:** `.tmp-p729-evidence/multiprocess/p729-negative-control-*/node-a.log` (PASS) و `node-b.log`
(FAIL با متن دقیق assertion).

**یک محدودیت که همین اجرا نشان داد (و پنهان نمی‌کنم):** runner فعلی در صورت شکست یک نقش،
`scenario.json` نمی‌نویسد و تا پایان بودجهٔ انتظار می‌ماند. این رفتار برای *ابزار تست* است، نه برای کد
محصول، ولی در §K به‌عنوان کار باقی‌ماندهٔ ابزار ثبت شده است.

---

## G. بستن یافته‌های ۷.۲۸

### G.1. جدول بستن

| یافته (فاز ۷.۲۸) | وضعیت | شاهد در این فاز |
| --- | --- | --- |
| **F-728-01** — hard-delete کاربر هیچ رویداد لغو تولید نمی‌کند؛ در asymmetric trust توکن تا `exp` معتبر می‌ماند (باند ۳۰۰s) | **CLOSED** | بررسی وجود ردیف در `check()`: نبود ردیف ⇒ `unknown-principal` ⇒ 401/4401. تست ۴۹F که خلاف این را pin کرده بود، ارتقا یافت (§G.2) |
| **F-728-02** — سوکت باز کاربر حذف‌شده/لغو‌شده تا بسته‌شدن خودش زنده می‌ماند | **CLOSED** | `node-b` در سناریوی چند-پروسه‌ای، بدون هیچ رویدادی، **هر دو** سوکت باز را بست (§E.2) |
| **F-728-03** — نبود `RABBITMQ_URL` ⇒ deny-set خالی ⇒ لغو فقط با TTL | **CLOSED** | حقیقت ماندگار در هر سه پروسه با broker حذف‌شده کار کرد؛ و در نبود **منبع قابل‌اعتماد** رفتار **fail-closed** است، نه TTL (§C.2) |
| **F-728-04** — کاربر بدون `tenantId` هرگز رویداد لغو تولید نمی‌کند (فقط warning) | **CLOSED** | رد هویت بدون `tid` در مرز ورود (`tenant-mismatch`) ⇒ دیگر به مرحلهٔ «تولید رویداد» نمی‌رسد (§C.3) |

### G.2. تنها تغییر قرارداد آزمون (آگاهانه و به‌سمت سخت‌تر)

در `apps/api/test/messaging.e2e-spec.ts` تستی وجود داشت با نام
«`answers a token whose user no longer exists the way this trust level defines it`» که صریحاً
**پذیرش** یک توکن با حساب حذف‌شده را در وضعیت اعتماد نامتقارن تثبیت می‌کرد (همان شکاف F-728-01) و
کامنتش می‌گفت «تا ساکت تغییر نکند». این فاز همان شکاف را می‌بندد، پس تست **ارتقا** یافت:

| قبل | بعد |
| --- | --- |
| نام: «... the way this trust level defines it» | نام: «`refuses a token whose user no longer exists, at BOTH trust levels`» |
| در asymmetric: `connection.ready` می‌شد ⇒ **پذیرش** | در هر دو وضعیت: `close` با کد **4401** |
| دو شاخهٔ متفاوت بر اساس `TRUST` | یک assert مشترک (یعنی قرارداد سخت‌تر شد، نه شل‌تر) |

ترتیب شواهد این تصمیم: اجرای اول ۴۹F **79/79 → 78/79** شد (تنها همین تست)، سپس تست ارتقا یافت و اجرای
دوم **79/79 با exitCode=0** شد. هر دو run در `.tmp-p728-evidence/49f/` باقی مانده‌اند
(`p729-regression-deployment-*` شکست‌خورده، `p729-regression2-deployment-*` پاس).

## H. Regression

همهٔ اعداد زیر **پس از** آخرین وضعیت کد (تایمر اختصاصی + اصلاح ماژول + ارتقای تست ۴۹F) گرفته شده‌اند و
شمارش آن‌ها در `.tmp-p729-evidence/regression-729.json` ثبت شده است.

| # | سوئیت | فرمان (خروجی خلاصه) | نتیجه |
| --- | --- | --- | --- |
| ۱ | messaging (gateway، registry، heartbeat/timers) | `jest --runInBand --silent src/messaging` | **126/126** (۳ سوئیت) |
| ۲ | specهای هستهٔ ۷.۲۹ (revocation service + authority) | `jest ... src/auth/principal-revocation.service.spec.ts src/auth/principal-status.core.spec.ts` | **21/21** |
| ۳ | auth service + guards (شامل گارد جدید) | `jest ... src/auth/auth.service.spec.ts src/auth/guards` | **52/52** |
| ۴ | users controller (سازندهٔ سرویس در این فاز تغییر کرد) | `jest ... src/users/users.controller.spec.ts` | **12/12** |
| ۵ | tenant | `jest ... src/tenant` | **18/18** |
| ۶ | health (شامل probe باز‌نگری‌شده) | `jest ... src/health` | **72/72** |
| ۷ | platform/auth بخش ۱ (revocation، verifier، contract، policy) | `jest ... token-revocation token-verifier token-contract token-policy` | **96/96** |
| ۸ | platform/auth بخش ۲ (issuer، feed، tenant claims، permissions) | `jest ... token-issuer token-revocation-feed claims-tenant-resolver token-permission-source` | **46/46** |
| ۹ | platform/auth بخش ۳ (keyset، signing keys، jwks) | `jest ... token-keyset token-signing-keys token-jwks` | **61/61** |
| ۱۰ | مرز‌های معماری (چون ماژول‌ها import گرفتند، دوباره اجرا شد) | `jest --runInBand src/architecture-boundaries.spec.ts` | **28/28** |
| ۱۱ | drift + runtime policy + CI e2e contract | `jest ... prisma-drift-guard runtime-policy ci-e2e-contract` | **56/56** |
| ۱۲ | docker artifact guard | `jest ... src/docker-artifact-guard.spec.ts` | **8/8** |
| ۱۳ | کلاینت سوکت وب | `apps/web: jest ... src/lib/__tests__/messaging-socket.spec.ts` | **43/43** |
| ۱۴ | **سوئیت ۴۹F** (harness + e2e)، trust=deployment، DB ایزوله | `node scripts/run-messaging-49f.cjs --label=p729-regression2` | **79/79، exitCode 0** |

**جمع: 718/718 تست در ۳۷ سوئیت.** هیچ سوئیتی skip نشد.

**تأیید نهایی پس از پایان همهٔ ویرایش‌ها** (چهار spec قانونی همین فاز، یک‌جا):

```
jest src/auth/principal-revocation.service.spec.ts src/auth/principal-status.core.spec.ts \
     src/auth/guards/principal-status.guard.spec.ts src/messaging/messaging.gateway.heartbeat.spec.ts
→ Test Suites: 4 passed, 4 total · Tests: 50 passed, 50 total
```

### H.1. TypeScript strict روی سند جدید

```
node node_modules/typescript/bin/tsc -p apps/api/.tmp-p729-tsconfig-spec.json   → exit 0
```

این پیکر‌بندی از `apps/api/tsconfig.json` ارث می‌برد و اسپکِ چند-پروسه‌ای و کل closure وارداتش را با
تنظیمات strict خود پروژه بررسی می‌کند: **صفر خطا**.

پیکر‌بندی گسترده‌تر (`apps/api/.tmp-p729-tsconfig.json` = کل `src/**` + سند جدید) **یک** خطا می‌دهد:

```
src/modules/reporting/presentation/report-export-presentation.spec.ts(328,5):
  TS2741: Property 'openCount' is missing ...
```

این فایل **دست‌نخورده** است (`git status` برای آن خالی است ⇒ همان وضعیت HEAD) و از WIP فاز‌های دیگر
می‌آید؛ **توسط این فاز معرفی نشده** و برای شفافیت اینجا ثبت می‌شود، نه اینکه پنهان شود.

## I. ایمنی هدف (Target Safety) و refusal ها

`apps/api/scripts/run-revocation-729.cjs` پیش از هر اتصال این دروازه‌ها را اجباری می‌کند و هر رد شدن را در
`.tmp-p729-evidence/target-safety.json` ثبت می‌کند (**۱۲ refusal واقعی ثبت‌شده**):

| دروازه | متن refusal (در فایل شاهد) |
| --- | --- |
| فایل env مشخص و موجود باشد (`--env`) | `env file not found` |
| endpoint از فایل env استخراج شود | `env file with the cluster endpoint not found` |
| **لیست هرگز-لمس‌نکن** (`localhost:5545`, `127.0.0.1:5545`, `staging:5545`, `localhost:5432`, `127.0.0.1:5432`) | `resolved endpoint is on the never-touch list` (`localhost:5545`) |
| allowlist صریح (`localhost:15433` / `127.0.0.1:15433`) | `resolved endpoint is not in the allowlist` (`localhost:6000`) |
| نام DB باید `^core_db_p729[a-z0-9_]{0,20}$` باشد | `isolated database name does not match the phase pattern` (`core_db`) |
| نام DB نباید با DB مشترکِ فایل env یکی باشد | `isolated database name equals the shared database in the env file` |
| DB باید موجود باشد (ایجاد/مهاجرت فقط با `--prepare-db`) | `the isolated database does not exist; run with --prepare-db` |
| **اتستیشن هویت کلاستر** (`pg_control_system().system_id`) | `no cluster identity attestation: set E2E_729_ACCEPT_CLUSTER` و `E2E_729_ACCEPT_CLUSTER does not match the resolved cluster` |
| اتصال واقعی به کلاستر | `could not connect to the resolved cluster` |

نکات ایمنیِ اجرا:

* **هیچ دستور مخرّبی اجرا نشد**: بدون `git commit/reset/checkout/stash/clean`، بدون `DROP`، بدون
  `npm run test:e2e` سراسری، بدون لمس `:5545` یا DB مشترک.
* **کشتن پروسه**: فقط Node‌هایی کشته شدند که command line آن‌ها به‌صراحت همین سناریو/runner را نشان
  می‌داد — هرگز بر اساس نام.
* **کلید امضا**: هر اجرا یک RSA 2048-bit تازه می‌سازد (در `scenario.json`: `kid=e2e729-e80fe339`)؛ هیچ
  کلید ثابتی در مخزن نمی‌ماند و «امضای نامتقارن واقعی» حفظ می‌شود.
* **بدون واسطه در فرزندان**: `RABBITMQ_URL` از env فرزندان حذف می‌شود (§E.4).
* **پاک‌سازی**: دایرکتوری هم‌روندی در `finally` حذف می‌شود؛ اجرا‌های میانی (main/run2..run4/run5..run9)
  پس از پایان کار حذف شدند تا فقط شاهدِ پاس و شاهدِ کنترل منفی باقی بماند.

---

## J. Git و WIP

| مورد | مقدار |
| --- | --- |
| شاخه | `ui-redesign` |
| `HEAD` | `6ebdb4c` |
| staged | **0** |
| modified | ۲۹۳ |
| untracked | ۸۹۹ (اکثریت مطلق: شواهد و اسکریپت‌های `.tmp-*` فاز‌های ۶.x–۷.۲۸) |
| deleted (un-staged) | ۴ (فایل‌های `PHASE_A_*` قدیمی؛ **توسط این فاز حذف نشدند**) |
| stash | ۰ |
| commit / reset / checkout / clean | **انجام نشد** |

**سازگاری با WIP:** هیچ فایلی revert یا باز‌نویسی نشد؛ تغییرات این فاز روی همان working tree موجود اعمال
شد و هیچ migration یا تغییر schema اضافه نکرد (به همین دلیل `prisma-drift-guard` هم سبز است).

فایل‌های همین فاز:

```
 M apps/api/src/messaging/messaging.gateway.ts        (+ تایمر اختصاصی، trigger، onModuleDestroy)
 M apps/api/src/messaging/messaging.module.ts         (import PrincipalRevocationModule)
 M apps/api/src/messaging/messaging.gateway.spec.ts
 M apps/api/src/config/env.validation.ts              (AUTH_PRINCIPAL_RECHECK_MS)
 M apps/api/src/health/revocation-feed.probe.ts       (اعلام posture «durable»)
 M apps/api/test/messaging.e2e-spec.ts                (ارتقای تست حذف‌شده، §G.2)
 M apps/api/src/auth/auth.module.ts · src/app.module.ts · src/core-app.module.ts   (سیم‌کشی + APP_GUARD)
 M apps/api/package.json · package.json               (اسکریپت‌های اجرا)
?? apps/api/src/auth/principal-status.core.ts (+ spec)
?? apps/api/src/auth/principal-revocation.service.ts · principal-revocation.module.ts (+ spec)
?? apps/api/src/auth/guards/principal-status.guard.ts (+ spec)
?? apps/api/src/platform/auth/principal-status.contract.ts
?? apps/api/src/messaging/messaging.gateway.heartbeat.spec.ts
?? apps/api/test/revocation-multiprocess.e2e-spec.ts
?? apps/api/scripts/run-revocation-729.cjs · apps/api/jest-revocation-729.config.js
?? apps/api/.tmp-p729-tsconfig.json · apps/api/.tmp-p729-tsconfig-spec.json
?? .tmp-p729-evidence/ · .tmp-p729-{same,offallow,bad-endpoint}.env
```

---

---

## K. موارد باقی‌مانده، NOT RUN، و کار‌های بعدی

### K.1. چیز‌هایی که **اجرا نشدند** (صریح و بدون لاپوشانی)

| مورد | وضعیت | چرا |
| --- | --- | --- |
| تحویل رویداد لغو بین پروسه‌ها از طریق broker واقعی | **NOT RUN** | سناریوی عمدی «بدون broker» بود تا *کفایت مسیر ماندگار* اثبات شود. مسیر broker (انتشار/مصرف) همان مسیر ۷.۲۷/۷.۲۸ است و این فاز آن را تغییر نداده |
| `RABBITMQ_URL` در محیط production/staging واقعی | **NOT RUN** | هیچ محیط production ای لمس نشد (شروط ایمنی §I) |
| `npm run test:e2e` سراسری مخزن | **NOT RUN** | به DB مشترک و fixture فاز‌های دیگر وابسته است؛ خارج از دامنه و خارج از شرط ایمنی |
| رفتار گارد در مسیر CMS برای endpointهای `@Public` به‌صورت انت‌ها-به-انت‌ها در مرورگر | **NOT RUN** | مسیر‌های عمومی با unit spec پوشش داده شده‌اند؛ E2E مرورگری خارج از دامنه بود |
| اندازه‌گیری تأخیر تحت بار (تعداد زیاد سوکت/کاربر) | **NOT RUN** | هزینهٔ واقعی «یک خواندن PK به‌ازای هر کاربر در هر تیک» اندازه‌گیری نشد؛ در §K.3 به‌عنوان کار بعدی ثبت است |

### K.2. نقص‌های ابزار آزمون که در مسیر همین فاز پیدا و اصلاح شدند

| # | نقص | اثر | اصلاح |
| --- | --- | --- | --- |
| ۱ | Jest بدون `--experimental-vm-modules` | بار‌گذاری ESM (پکیج‌های Nest) شکست می‌خورد | فلگ در spawn فرزندان runner |
| ۲ | `TenantContextGuard` بدون middleware زمینهٔ درخواست | خطای ۴۰۳ گمراه‌کننده: `enterWith` داخل فریم گارد که await دارد، در handler دیده نمی‌شد | سیم‌کشی `app.use(RequestContextMiddleware)` |
| ۳ | `REDIS_CLIENT` در `SessionService` | injector مستقل `AuthModule` آن را resolve می‌کرد و stub قبلی کافی نبود | stub **global** برای ماژول در harness |
| ۴ | تایمر سوکت بی‌کار | سقف تشخیص `max(30s, recheck)` در حالی که پیکر‌بندی `recheck` را وعده می‌داد | تایمر اختصاصی (§C.4) + assertion دولایه در spec |
| ۵ | `MessagingModule` بدون import ماژول لغو | شکست boot کل پروسه (نقص در گراف DI واقعی، نه در unit spec) | `PrincipalRevocationModule` در importهای ماژول |
| ۶ | runner پس از شکست یک نقش | منتظر سیگنال می‌ماند و `scenario.json` نمی‌نویسد | **باقی‌مانده** (زیر، در K.3) |

### K.3. کار‌های بعدی پیشنهادی (خارج از دامنهٔ این فاز)

1. **افزودن metric/counter** برای `principal-status` (نرخ `revoked` / `unavailable` به تفکیک مسیر HTTP و
   سوکت) — امروز فقط لاگ داریم و در حادثه، «چند هویت رد شد» از لاگ درست نمی‌آید.
2. **آستانه‌گزینی و alert** روی `unavailable`: این حالت fail-closed است و درست رفتار می‌کند، ولی اگر
   DB ناپایدار شود، اثر آن «قطعی سرویس» است؛ باید اعلام شود، نه اینکه کشف شود.
3. **اصلاح runner**: نوشتن `scenario.json` حتی وقتی نقشی شکست می‌خورد (امروز فقط علامت‌های success
   نوشته می‌شود) — تا شاهد شکست هم به‌طور ماشین‌خوان ثبت شود.
4. **اندازه‌گیری هزینه**: نرخ خواندن PK در بار واقعی (چند سوکت به‌ازای هر کاربر) برای انتخاب پیش‌فرض
   `AUTH_PRINCIPAL_RECHECK_MS` در production (پیش‌فرض امروز ۳۰s است).
5. **کارایی**: اگر لازم شد، بررسی امکان batch کردن باز‌بینی چند کاربر در یک تیک (بدون هیچ کش).

### K.4. آنچه این فاز **ادعا نمی‌کند**

* ادعا نمی‌کند «لغو در همهٔ پروسه‌ها در ۱۵۰۰ میلی‌ثانیه قطعی است»؛ می‌گوید هر سوکت باز با فاصلهٔ
  حداکثر `AUTH_PRINCIPAL_RECHECK_MS` پرسش می‌شود و اندازه‌گیری واقعی §E.2 چند ثانیه بود.
* ادعا نمی‌کند «broker لازم نیست»؛ می‌گوید broker **منبع حقیقت** نیست و در نبودش امنیت ساقط نمی‌شود
  (فقط بسته‌شدن سوکت‌های دیگران تا تیک بعدی دیر می‌شود).
* ادعا نمی‌کند تمام مسیر‌های legacy محصول به این قرارداد مهاجرت کرده‌اند؛ این فاز مسیر احراز هویت و
  سوکت را می‌بندد، نه هر نوشتارِ لغو در هر ماژول را باز‌بینی می‌کند.

---

---

## Appendix — نقشهٔ شواهد و بازتولید

### A.1. درخت شواهد این فاز

```
.tmp-p729-evidence/
├─ multiprocess/
│  ├─ p729-final-20261029T184117-f864f3/     ← اجرای پایانی: PASS (outcome=pass، هر سه نقش exit 0)
│  │  ├─ scenario.json                        (هدف، attestation، posture، همهٔ سیگنال‌ها)
│  │  └─ node-a.log · node-b.log · node-c.log (سه گواهی Jest جدا)
│  └─ p729-negative-control-20261029T185504-a10d95/  ← کنترل منفی: node-a PASS، node-b FAIL
│     ├─ node-a.log · node-b.log              (متن دقیق assertion شکست‌خورده)
│     └─ runner.log
├─ target-safety.json                        ← ۱۲ refusal واقعی (جدول §I)
└─ regression-729.json                       ← شمارش همهٔ ۳۷ سوئیت/۷۱۸ تست (§H)
```

دست‌نخورده: `.tmp-p726-evidence/`، `.tmp-p727-evidence/`، `.tmp-p728-evidence/` (شامل هر دو run سوئیت ۴۹F).

### A.2. بازتولید

```powershell
# ۰) attestation را از خود کلاستر بگیرید و آن‌چه را که با چشمان خودتان دیده‌اید اعلام کنید
#    (runner بدون این مقدار، اجرا را رد می‌کند — §I)

# ۱) آماده‌سازی DB ایزوله (تنها مسیری که ایجاد/مهاجرت می‌کند)
cd E:\Ariya-Dev\apps\api
$env:E2E_729_ACCEPT_CLUSTER='<system_id>'
node scripts/run-revocation-729.cjs --prepare-db

# ۲) اجرای سناریوی سه-پروسه‌ای (بدون broker در فرزندان)
node scripts/run-revocation-729.cjs

# ۳) کنترل منفی: همان سناریو، تنها با فاصلهٔ باز‌بینی قدیمی
$env:E2E_729_RECHECK_MS='30000'
node scripts/run-revocation-729.cjs --label=p729-negative-control

# ۴) سوئیت ۴۹F (ایزوله)
$env:E2E_49F_ACCEPT_CLUSTER='<system_id>'
node scripts/run-messaging-49f.cjs --label=<label>

# ۵) type-check سند چند-پروسه‌ای (strict پروژه)
cd E:\Ariya-Dev
node node_modules/typescript/bin/tsc -p apps/api/.tmp-p729-tsconfig-spec.json
```

### A.3. پیکر‌بندی‌های قابل تغییر در سناریو

| متغیر | پیش‌فرض | کارکرد |
| --- | --- | --- |
| `E2E_729_RECHECK_MS` | `1500` | `AUTH_PRINCIPAL_RECHECK_MS` فرزندان (کنترل منفی از همین استفاده کرد) |
| `E2E_729_CLOSE_WAIT_MS` | `12000` | بودجهٔ بسته‌شدن سوکت در `assertClosed` |
| `E2E_729_ACCEPT_CLUSTER` | — | **اجباری**: attestation هویت کلاستر |
| `E2E_729_ENV_FILE` (یا `--target-env=<path>`) | `.env` | منبع endpoint (allowlist/never-touch روی آن اعمال می‌شود) |
| `--prepare-db` | — | تنها مسیری که DB ایزوله را **می‌سازد/مهاجرت می‌دهد** (پس از همهٔ دروازه‌ها) |
| `--label=<name>` | — | پیشوند نام دایرکتوری شاهد در `.tmp-p729-evidence/multiprocess/` |

### A.4. نگاشت ادعا ← شاهد

| ادعا | شاهد ماشین‌خوان |
| --- | --- |
| لغو فوری در پروسه‌ای بدون broker و با deny-set خالی | `multiprocess/p729-final-*/scenario.json` → `signals.b.victimSocketsClosed = 2`، `detectionMs` |
| سقوط HTTP از 200 به 401 برای قربانی، بدون آسیب به bystander | همان → `signals.a/b/c` (`victimHttp`, `bystanderHttp`) |
| رد دست‌دادن تازه با 4401 پس از لغو (حتی در پروسهٔ تازه) | همان → `signals.b.newHandshake.code = 4401`، `signals.c.newHandshake.code = 4401` |
| علّیتِ تایمر باز‌بینی مجوز | `multiprocess/p729-negative-control-*/node-b.log` (FAIL) در برابر `p729-final-*/node-b.log` (PASS) |
| ایمنی هدف | `.tmp-p729-evidence/target-safety.json` (۱۲ refusal) |
| رگرسیون | `.tmp-p729-evidence/regression-729.json` (۳۷ سوئیت، ۷۱۸ تست) |

---

**پایان گزارش فاز ۷.۲۹.**
