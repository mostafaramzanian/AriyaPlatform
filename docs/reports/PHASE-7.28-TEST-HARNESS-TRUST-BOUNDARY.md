# Phase 7.28 — سخت‌سازی Harness آزمون و تصمیم مرز اعتماد

> **هدف:** پایدارکردن زیرساخت آزمون ۴۹F (TypeScript strict، teardown قطعی، اجرای ایزوله) و آماده‌کردن
> تصمیم امنیتی «کاربر حذف‌شده / deny-set / TTL» — **بدون** باز‌نویسی قابلیت پیام‌رسانی که در ۷.۲۷ تثبیت شد.
>
> **مخزن:** `E:\Ariya-Dev` — شاخه `ui-redesign` — `HEAD 6ebdb4c` (بدون commit/stage/stash/reset/checkout)
> **تاریخ اجرا:** 2026-10-29 (UTC)، بازهٔ 17:05–17:25Z
> **گزارش‌های مرتبط:** `docs/reports/PHASE-7.25-MESSAGING-ACCEPTANCE.md`،
> `docs/reports/PHASE-7.27-REALTIME-TIMESTAMP-CONTRACT.md`، `docs/reports/PHASE_49F_MESSAGING_CONTRACT.md`
> **شواهد این فاز:** `.tmp-p728-evidence/49f/` (هر run یک دایرکتوری)، `.tmp-p728-evidence/regression/`،
> `.tmp-p728-evidence/summary.json`، `.tmp-p728-evidence/target-safety.json`
> **شواهد فاز‌های قبل:** دست‌نخورده (`.tmp-p726-evidence/`، `.tmp-p727-evidence/`، `.tmp-p72*-*`)

---

## A. خلاصهٔ مدیریتی

| مورد | وضعیت | عدد/شاهد |
| --- | --- | --- |
| **A — پنج خطای TypeScript سوئیت ۴۹F** | **PASS** | ۵ خطا → ۰؛ `tsc -p .tmp-p728-tsconfig-49f.json` با `strict` پروژه، exit 0؛ هیچ `any`/`@ts-ignore`/`warnOnly` اضافه نشد |
| **B — teardown قطعی** | **PASS** | ۱۷ تست DB-free روی خود harness + ۷ تست teardown در سوئیت؛ اجرای سوئیت با `forceExit: false` و `detectOpenHandles: true` بدون پیام «Jest did not exit» |
| **C — اجرای ایزوله** | **PASS** | `npm run test:e2e:messaging-49f` → **79/79** (دو وضعیت اعتماد)، DB ایزوله `core_db_p728iso`، ۱۰ مسیر refusal واقعی |
| **D — Trust Boundary** | **PASS — DOCUMENTED / PENDING DECISION** | رفتار فعلی از کد استخراج شد؛ پنجرهٔ اعتماد ≤ ۳۰۰ ثانیه؛ سه گزینه مستند؛ **هیچ تغییر سیاست امنیتی انجام نشد** |
| **E — Regression** | **PASS** | ۴۹F: 79/79 ×۲ وضعیت، S12: 35/35، gateway+registry: 102/102، JwtAuthGuard: 5/5، token family: 179/179، web socket client: 43/43 |

**نتیجهٔ اصلی:** هر سه مورد اول با اجرای واقعی و شاهد اجرایی بسته شد و مورد چهارم به یک تصمیم
مستند با شواهد کافی رسید. **هیچ فایل تولیدی (product) تغییر نکرد**؛ تنها فایل‌های تست، اسکریپت اجرای تست،
پیکر‌بندی Jest و دو `package.json` (فقط افزودن سه اسکریپت تست) لمس شدند.

**تفکیک صریح:** `PASS` فقط برای چیزی نوشته شده که اجرا شد. موردی که اجرا نشد (`NOT RUN`) یا تصمیم محصول
می‌خواهد (`PENDING DECISION`) در §I فهرست شده است.

---

## B. Baseline

### B.1. وضعیت مخزن پیش از هر تغییر

| مورد | مقدار |
| --- | --- |
| مسیر واقعی | `E:\Ariya-Dev` |
| شاخه / HEAD | `ui-redesign` / `6ebdb4c` |
| فایل‌های modified | **281** (شامل ۲ فایل فاز ۷.۲۷: `apps/api/test/messaging.e2e-spec.ts` و `docs/reports/PHASE_49F_MESSAGING_CONTRACT.md`) |
| فایل‌های untracked | **872** |
| staged | **0** |

### B.2. پنج خطای TypeScript (بازتولید پیش از اصلاح)

فرمان بازتولید (با تنظیمات strict واقعی پروژه؛ `tsconfig.json` در `apps/api` مقدار `strict: true` دارد):

```
cd E:\Ariya-Dev
node node_modules/typescript/bin/tsc -p apps/api/.tmp-p728-tsconfig-49f.json
```

خروجی (exit 2):

| # | محل | متن خطا | ماهیت |
| --- | --- | --- | --- |
| ۱ | `test/messaging.e2e-spec.ts(139,19)` | `TS2694: Namespace 'Prisma' has no exported member 'UserCreateInput'` | import از کلاینت اشتباه |
| ۲ | `test/messaging.e2e-spec.ts(313,13)` | `TS2322: Type 'keyof SocketPayloads' is not assignable to type 'string'` (+ `Type 'number'…`) | index signature در نقشهٔ payload |
| ۳ | `test/messaging.e2e-spec.ts(906,21)` | `TS2694: … no exported member 'MessageAttachmentCreateInput'` | همان import اشتباه |
| ۴ | `test/messaging.e2e-spec.ts(1201,19)` | `TS2339: Property 'body' does not exist on type '{ id: string; }'` | نوع payload ناقص |
| ۵ | `test/messaging.e2e-spec.ts(1202,19)` | `TS2339: Property 'senderId' does not exist on type '{ id: string; }'` | همان نوع ناقص |

این پنج خطا در ۷.۲۷ با `diagnostics: { warnOnly: true }` اجرا می‌شدند (پیکر‌بندی موقت
`apps/api/.tmp-p727-jest-messaging.json`) و بنابراین دیده نمی‌شدند؛ خودِ ۷.۲۷ نیز آن‌ها را به‌عنوان
«خطای از پیش موجود» ثبت کرده بود.

### B.3. وضعیت ۴۹F پیش از اصلاح

| اجرا | نتیجه |
| --- | --- |
| `node .tmp-p728-drive.cjs --harness-only` (پیش از تکمیل ماژول) | exit 1 — ts-jest در حالت strict پیش از اجرای هر تست متوقف شد (`TS2305`, `TS2344`) |
| سوئیت ۴۹F در پایان ۷.۲۷ | 55/55 در هر دو وضعیت (با `warnOnly`) |

نکتهٔ مهم برای گزارش: دو شکست میانی بالا **شاهد زندهٔ فعال‌بودن strict diagnostics** هستند؛ در آن اجرا‌ها
هیچ تستی اجرا نشد و اجرا با کد ۱ متوقف شد — دقیقاً همان رفتاری که §A می‌خواست و `warnOnly` از آن
جلو‌گیری می‌کرد.

---

## C. بخش A — خطا‌های TypeScript

### C.1. علت واقعی هر خطا و اصلاح انجام‌شده

| خطا | علت واقعی | اصلاح | نوع تغییر |
| --- | --- | --- | --- |
| ۱ و ۳ (`Prisma.UserCreateInput`, `Prisma.MessageAttachmentCreateInput`) | سوئیت `Prisma` را از `@prisma/client` می‌گرفت. در این مخزن هر owner کلاینت خودش را دارد و `PrismaService` از `src/generated/core-client` مشتق می‌شود؛ پروژهٔ ریشهٔ `@prisma/client` (schema یکپارچهٔ قدیمی) مدل `User` را ندارد | `import type { Prisma } from '../src/generated/core-client'` — همان کاری که `messaging-tenant-isolation.e2e-spec.ts:21` و `notifications.e2e-spec.ts:15` از قبل می‌کنند | **فقط تست** |
| ۳ (پس از رفع import) | با import درست، خطای پنهان آشکار شد: `TS2352` — fixture کلید‌های خارجی **اسکالر** (`conversationId`, `uploadedBy`) می‌نویسد، پس نوع درست `MessageAttachmentUncheckedCreateInput` است نه واریانت checked که `conversation`/`uploader` می‌خواهد | تغییر نوع به `MessageAttachmentUncheckedCreateInput` (همان واریانتی که `messaging-tenant-isolation.e2e-spec.ts:376` استفاده می‌کند) | **فقط تست** |
| ۲ (`keyof SocketPayloads` ⊄ `string`) | نقشهٔ payload یک index signature داشت: `[event: string]: unknown`. این باعث می‌شود `keyof` شامل `number` شود، پس نوشتن نام رویداد در آرایهٔ waiterها قابل type-check نبود — و بدتر: یک typo در نام رویداد کامپایل می‌شد و در زمان اجرا فقط یک timeout پنج‌ثانیه‌ای می‌داد | حذف index signature؛ نقشه همان شش رویداد واقعی است. generic از روی تابع برداشته شد و روی Promise نشست، بنابراین `as SocketHarness['waitFor']` (assertion روی کل تابع) حذف شد | **فقط تست** |
| ۴ و ۵ (`body`, `senderId` روی `{ id: string }`) | `SocketPayloads['message.created']` به‌صورت `{ id: string }` دست‌نویس شده بود، در حالی که سرور `MessageDto` کامل را publish می‌کند (`messaging.service.ts:697`) | نوع payload به `MessageDto` وارد‌شده از `../src/messaging/messaging.service` تغییر کرد | **فقط تست** |

### C.2. assertionهای باقی‌مانده (کم و مستند)

دو cast باقی مانده و هر دو **باریک و ضروری** هستند، با توضیح در کد: `existing.data as M[K]` و
`resolve(data as M[K])` در `test/support/messaging-socket-harness.ts` — فریم از JSON به‌صورت `unknown`
می‌رسد و نام رویداد است که آن را به یک نوع payload گره می‌زند (همان کاری که هر کلاینت واقعی می‌کند).
هیچ `any` و هیچ `@ts-ignore` اضافه نشد.

### C.3. چیزی که تضعیف **نشد**

| مورد | وضعیت |
| --- | --- |
| `strict` در `tsconfig.json` پروژه | دست‌نخورده |
| `diagnostics` در ts-jest | نه خاموش شد نه `warnOnly`؛ پیکر‌بندی جدید `jest-messaging-49f.config.js` هیچ override ای ندارد |
| assertionهای امنیتی (JWT، tenant، membership) | هیچ‌کدام حذف یا شل نشد؛ ۴۹F همچنان 4401، 404 برای non-member و 422 برای فیلد تزریقی را assert می‌کند |
| الگوریتم توکن | RS256 deployment دست‌نخورده؛ مسیر HS256 فقط به‌عنوان posture «legacy» قابل انتخاب است، نه shortcut |

### C.4. نتیجهٔ compiler/ts-jest

```
node node_modules/typescript/bin/tsc -p apps/api/.tmp-p728-tsconfig-49f.json   →  exit 0
npm run test:e2e:messaging-49f --workspace=apps/api                            →  79/79، exit 0
```

پیکر‌بندی `.tmp-p728-tsconfig-49f.json` همان `apps/api/tsconfig.json` است با `include` گسترده‌شده به
`test/messaging.e2e-spec.ts` و `exclude` فایل‌های `*.spec.ts` تولیدی، تا خطای از پیش موجود و نامرتبط
`src/modules/reporting/presentation/report-export-presentation.spec.ts:328` این بررسی را آلوده نکند (§I).

---

## D. بخش B — Teardown

### D.1. ممیزی منابع سوئیت

| منبع | کجا ساخته می‌شود | کجا بسته می‌شد (قبل) | مسیر شکست (قبل) | وضعیت ۷.۲۸ |
| --- | --- | --- | --- | --- |
| WebSocketهای کلاینت | `openSocket()` در سوئیت | در تست‌های موفق صریحاً؛ در دو describe با آرایهٔ محلی + `afterEach` | **نشت:** assertion که پیش از `close()` شکست می‌خورد socket را باز می‌گذاشت؛ در describe «WebSocket handshake» هیچ teardown ای نبود | registry سراسری run + `afterEach` بیرونی |
| timerهای `waitFor` | هر `waitFor` یک `setTimeout` می‌ساخت | فقط با رسیدن فریم یا اتمام timeout | **نشت:** waiter معلق تا ۵ ثانیه event loop را نگه می‌داشت | با مرگ socket لغو و timer پاک می‌شود |
| waiterهای معلق (Promise) | `waitFor` | — | هرگز reject نمی‌شدند | با `cancelWaiters()` reject می‌شوند |
| heartbeat گیت‌وی (`setInterval`) | `MessagingGateway.onModuleInit` | `onModuleDestroy` (unref دارد) | — | با `app.close()` بسته می‌شود |
| Prisma Client | `PrismaService` (ماژول تست) | `onModuleDestroy → $disconnect` | اگر `app.close()` اجرا نشود باقی می‌ماند | `afterAll` گام‌به‌گام محافظت‌شده |
| HTTP server | `app.listen(0)` | `app.close()` | همان | همان + گارد مستقل |
| process فرزند | runner (`spawn`) | — | runner خودش مالک است | فقط PID همان run (`taskkill /T`) |
| fixtureهای DB (tenant/user/conversation) | `beforeAll` سوئیت | `afterAll` (سه `await` پشت‌سرهم) | **اولین rejection بقیه را رد می‌کرد** | `afterAll` با گام‌های مستقل و گزارش خطا |

### D.2. مکانیزم جدید

ماژول `apps/api/test/support/messaging-socket-harness.ts` (۴۳۲ خط) دو چیز را از سوئیت بیرون کشید تا
قابل تست شود:

1. **`SocketRunRegistry`** — مجموعهٔ handleهای **همان run**. `destroyAll()`: snapshot می‌گیرد، هر handle
   را داخل `try` خودش می‌بندد، close را با سقف زمانی (پیش‌فرض ۲۰۰۰ms) محدود می‌کند، handle
   از‌قبل‌بسته را فقط می‌شمارد (منتظر نمی‌ماند)، handle ای که بسته نمی‌شود را `forceClose()` می‌کند و
   **همه‌چیز را گزارش می‌دهد و هیچ‌وقت throw نمی‌کند** (تا خطای cleanup جای assertion اصلی را نگیرد).
   بار دوم صفر برمی‌گرداند (idempotent).
2. **`openSocket()`** — قبل از settle شدن handshake در registry ثبت می‌شود؛ اگر handshake شکست بخورد
   socket **همان‌جا آزاد می‌شود** و وارد registry نمی‌ماند؛ `waitFor`/`waitForFrames` owner دارند و با
   مرگ socket یا `destroy()` لغو و timerها پاک می‌شوند؛ `closed` همیشه resolve می‌شود.

در سوئیت: یک `afterEach` در describe بیرونی هر تست را با `sockets.destroyAll()` تمام می‌کند و
`expect(sockets.size).toBe(0)` را assert می‌کند؛ آرایه‌های محلی دو describe و `afterEach`هایشان حذف شدند
(چون روی مسیر شکست قابل اتکا نبودند).

### D.3. تست‌های teardown

**۱۷ تست DB-free** در `test/support/messaging-socket-harness.spec.ts` (یک `ws` server واقعی روی loopback
به‌جای گیت‌وی):

| گروه | تست‌ها |
| --- | --- |
| registry | close یک handle؛ چند handle هم‌زمان؛ handle از قبل بسته (بدون انتظار)؛ throw یکی مانع بقیه نشود؛ handle گیرکرده با سقف زمانی + `forceClose`؛ idempotency؛ handle اضافه‌شده پس از یک pass |
| harness | resolve روی open و تحویل فریم؛ نادیده‌گرفتن فریم غیر‌قابل‌parse؛ timeout و پاک‌شدن timer؛ مرگ socket و reject شدن waiter؛ `destroy()` و idempotency؛ handshake غیر‌قابل‌انجام و **نبودن handle در registry**؛ بستن چند socket در یک pass؛ **شکست setup پس از ساخت بخشی از منابع**؛ `waitForFrames` با شمارش و سقف زمانی؛ نبودن socket/waiter/timer باقی‌مانده |

**۷ تست teardown در سوئیت واقعی** (describe «socket teardown under failure»): assertion شکست‌خورده پیش از
subscribe؛ نبودن socket ارثی از تست قبل؛ timeout پیش از رویداد + لغو waiter؛ چند socket هم‌زمان؛
handshake رد‌شده و registry خالی؛ idempotency؛ «چیزی برای بستن نمانده».

### D.4. تصمیم `forceExit`

`jest-e2e.json` پروژه `forceExit: true` دارد. برای ۴۹F این مقدار **false** شد و `detectOpenHandles: true`
فعال شد: اگر سوئیت چیزی باز بگذارد باید بگوید («Jest did not exit…») نه اینکه process دور آن‌ها بسته شود.
سقف زمانی جایگزین آن در **runner** است (کشتن فرزند خودش با PID ثبت‌شده). در هر ۷۹ تست پیام
«Jest did not exit» ظاهر نشد و process طبیعی خارج شد.

### D.5. شاهد پاک‌سازی

| شاهد | مقدار |
| --- | --- |
| fixtureهای باقی‌مانده پس از اجرای سوئیت | `fixtureTenants = 0`، `conversations = 0`، `messages = 0`، `attachments = 0`، `messagingNotifications = 0` (در **هر** run موفق، §G) |
| سوکت/تایمر باقی‌مانده | بدون پیام «Jest did not exit» و بدون warning باز‌مانده |
| process مشترک | هیچ PM2/سرویس مشترکی متوقف یا restart نشد؛ فرزند کشته‌شده در کل فاز: صفر (هیچ run به سقف زمانی نرسید) |

---

## E. بخش C — اسکریپت اجرای ایزوله

### E.1. فرمان مستند

```bash
# از ریشهٔ مخزن (workspace apps/api):
npm run test:e2e:messaging-49f                 # خود سوئیت ۴۹F + تست‌های harness
npm run test:e2e:messaging-49f:harness         # فقط تست‌های DB-free harness
npm run test:e2e:messaging-49f:prepare         # ساخت/مهاجرت DB ایزوله، بدون اجرای تست

# معادل مستقیم:
node apps/api/scripts/run-messaging-49f.cjs [--trust=deployment|legacy] [--prepare-db]
     [--harness-only] [--check-target] [--prepare-only] [--specs=a.ts,b.ts]
     [--timeout-seconds=900] [--label=...] [--env-file=...]
```

سه اسکریپت در `apps/api/package.json` و یک passthrough در `package.json` ریشه افزوده شد
(تنها تغییر این فاز در فایل‌های `package.json`؛ هیچ dependency ای اضافه/حذف نشد).

### E.2. اعتبار‌سنجی مقصد پیش از هر نوشتن

ترتیب اجرا در `run-messaging-49f.cjs`:

1. مقصد از `CORE_DATABASE_URL` فایل env (پیش‌فرض `apps/api/.env`) گرفته می‌شود و **نام دیتابیس** با
   `E2E_49F_DATABASE` (پیش‌فرض `core_db_p728iso`) جایگزین می‌شود — نام دیتابیس هرگز از فایل خوانده نمی‌شود.
2. endpoint در **never-touch list** بررسی می‌شود: `5432`، `5433` (کلاستر staging مشترک)، `5544`/`5545`
   (پروکسی‌های e2e که به همان staging فوروارد می‌کنند) → refusal.
3. endpoint باید در **allowlist** باشد (پیش‌فرض `localhost:15433,127.0.0.1:15433` — کلاستر dev که
   `core_db_p726iso` و `core_db_p727` هم روی آن‌اند).
4. نام دیتابیس باید با `^core_db_p\d{3}[a-z0-9_]{0,20}$` بخواند **و** با نام دیتابیس مشترک فایل env
   برابر نباشد.
5. اتصال **فقط‌خواندنی** به دیتابیس `postgres` همان کلاستر: `pg_control_system()` (همان مکانیزمی که
   `test/global-setup.ts` استفاده می‌کند) و وجود/عدم‌وجود DB مقصد.
6. attestation: `E2E_PG_FORBIDDEN_SYSTEM_IDS` → refusal؛ `E2E_PG_EXPECTED_SYSTEM_ID` باید برابر باشد؛
   اگر هیچ‌کدام تنظیم نشده باشد، اپراتور باید شناسهٔ کلاستر را با `E2E_49F_ACCEPT_CLUSTER` تأیید کند.
7. عدم موفقیت اتصال = refusal (بدون fallback به مقصد دیگر).

**هیچ نوشتنی پیش از عبور از این هفت گام رخ نمی‌دهد**؛ نه `CREATE DATABASE`، نه migration، نه اجرای Jest.

### E.3. ماتریس refusal واقعی (§C/§14)

| # | سناریو | فرمان/متغیر | نتیجه |
| --- | --- | --- | --- |
| ۱ | تأییدیهٔ کلاستر داده نشده | `--check-target` | exit 2 — «no cluster identity attestation» |
| ۲ | نام دیتابیس مشترک | `E2E_49F_DATABASE=core_db` | exit 2 — «does not match the phase-scoped pattern» |
| ۳ | endpoint استیجینگ (پروکسی e2e) | `E2E_49F_ENV_FILE=.env.e2e` | exit 2 — «resolved endpoint is on the never-touch list» |
| ۴ | فایل env ناموجود | `E2E_49F_ENV_FILE=missing.env` | exit 2 — «env file … not found» |
| ۵ | endpoint خارج از allowlist | `E2E_49F_ALLOWED_ENDPOINTS=localhost:9999` | exit 2 — «not in the allowlist» |
| ۶ | کلاستر دیگر | `E2E_PG_EXPECTED_SYSTEM_ID=1` | exit 2 — «does not match E2E_PG_EXPECTED_SYSTEM_ID» |
| ۷ | کلاستر در لیست ممنوع | `E2E_PG_FORBIDDEN_SYSTEM_IDS=<id>` | exit 2 — «listed in E2E_PG_FORBIDDEN_SYSTEM_IDS» |
| ۸ | تأییدیهٔ نادرست | `E2E_49F_ACCEPT_CLUSTER=12345` | exit 2 — «does not match the resolved cluster» |
| ۹ | تأییدیهٔ صحیح | `E2E_49F_ACCEPT_CLUSTER=<id> --check-target` | exit 0 — «target validated; no test was run» |
| ۱۰ | اجرا روی DB ایزوله بدون schema | (DB خالی) | exit 2 — «has no tables; the Core schema was never applied» |

جزئیات هر مورد با run ID و `jestStarted: false` در `.tmp-p728-evidence/target-safety.json` ثبت شده است.

### E.4. JWT و تنظیمات چندخطی

| مورد | راه‌حل ۷.۲۸ |
| --- | --- |
| تولید توکن | سوئیت از `TokenIssuer` خود اپ توکن می‌سازد؛ هیچ توکن ثابتی در فایل تست نیست |
| کلید deployment | runner در هر run یک **key pair ‎2048-bit RSA تازه** می‌سازد و به شکل قراردادی `JWT_SIGNING_KEYS` + `JWT_ACTIVE_KEY_ID` در محیط فرزند قرار می‌دهد (kid یکتا، بدون `retireAt` طبق §B8) |
| کلید legacy | یک secret تصادفی per-run (۳۲ بایت) در `JWT_SECRET`؛ مقدار هیچ‌گاه چاپ یا ذخیره نمی‌شود |
| multiline | مقدار از طریق **محیط process** منتقل می‌شود؛ هیچ regex تک‌خطی روی `JWT_SIGNING_KEYS` اعمال نمی‌شود (علت A3 در ۷.۲۷) |
| عدم‌تقارن → legacy | در حالت legacy نام‌های مادی asymmetric از محیط فرزند حذف می‌شوند و سوئیت `TokenPolicy` را با view فیلتر‌شده می‌سازد (چون Prisma Client متغیر‌های **غایب** را از `.env` برمی‌گرداند) |

**اندازه‌گیری مجدد مکانیزم A4 (۷.۲۷) در این فاز** با script `.tmp-p728-envprobe.cjs`:

| حالت | نتیجه |
| --- | --- |
| متغیر از قبل توسط والد set شده | «parent value kept» (طول ۱۶ و ۱۷ = همان مقادیر probe) |
| متغیر حذف/غایب | «present (len=14) / (len=1774)» = مقادیر `apps/api/.env` دوباره اعمال شد |

یعنی: **set کردن برنده است، delete کردن باطل می‌شود** — همین یک واقعیت، هم راهبرد کلید پرس‌شوندهٔ این فاز را
توجیه می‌کند و هم توضیح می‌دهد چرا اجرای «legacy» فاز ۷.۲۶ در واقع asymmetric بود.

### E.5. lifecycle

| مرحله | رفتار |
| --- | --- |
| run ID | `messaging-49f-<trust>-<UTC timestamp>-<6 hex>` |
| فرآیند | تنها فرزند: `jest`؛ PID در `meta.json` ثبت می‌شود |
| سقف زمانی | پیش‌فرض ۹۰۰s؛ در صورت عبور، `taskkill /PID <pid> /T /F` **فقط روی همان فرزند** |
| SIGINT/SIGTERM | فرزند کشته می‌شود، teardown همان run اجرا و `exitCode=130` ثبت می‌شود |
| exit code | کد واقعی Jest حفظ می‌شود؛ `2` = refusal پیش از هر نوشتن؛ `4` = fixture باقی‌مانده؛ `5` = timeout |
| شاهد | `meta.json`، `jest-results.json`، `jest.out.log`، `jest.err.log` در `.tmp-p728-evidence/49f/<runId>/` |
| پاک‌سازی | پیش/پس از اجرا شمارش جدول‌ها و fixtureهای `msg-tenant-*` خوانده و در `meta.postRun` ثبت می‌شود |

### E.6. اجرای مرتبط با همان مقصد (`--specs`)

`--specs=test/messaging-tenant-isolation.e2e-spec.ts` همان تصمیم مقصد، همان کلید‌های موقت و همان teardown
را روی یک suite دیگر اعمال می‌کند (پیکر‌بندی Jest موقت در دایرکتوری همان run نوشته می‌شود، نه در مخزن).
این سوئیت خودش هم گارد دارد: اگر `CORE_DATABASE_URL` نام `core_db_p726iso` را نداشته باشد **refuse** می‌کند —
که در اجرای اول همین اتفاق افتاد (۳۵ تست، همه refusal) و سپس با `E2E_49F_DATABASE=core_db_p726iso`
۳۵/۳۵ سبز شد. دو لایهٔ ایمنی مستقل، هر دو واقعی.

---

## F. بخش D — Trust Boundary

### F.1. رفتار واقعی امروز (مستند به کد، نه به گزارش قبلی)

| پرسش | پاسخ کد |
| --- | --- |
| منبع حقیقت هویت | **legacy:** ردیف `User` در Core (`JwtStrategy.validate` و `MessagingGateway.handleConnection` هر دو می‌خوانند). **asymmetric:** claim های امضا‌شدهٔ توکن (`TokenVerifier.trustAsymmetric`, `token-verifier.ts:252`) — هیچ خواندی از Core انجام نمی‌شود |
| act لغو اعتبار در محصول | `AuthService.incrementTokenVersion` (`auth.service.ts:703`): `tokenVersion++` **و** publish رویداد `platform.revocation@v1` روی routing key `domain_events` — فقط اگر `tenantId` کاربر غیر‌null باشد (وگرنه با warning رد می‌شود) |
| deny-set | `InMemoryRevocationRegistry` (`token-revocation.ts:143`) — **در حافظهٔ هر process**، سقف `MAX_DENY_SET_ENTRIES`، هر entry با TTL = `maxAcceptedTtlSeconds` |
| کجا consult می‌شود | `TokenVerifier.trustAsymmetric` → `revocation.isRevoked(sub, ver)` (`token-verifier.ts:298`). چون HTTP guard و WS handshake هر دو از همین verifier می‌گذرند، **هر درخواست HTTP و هر handshake** بررسی می‌شود. مسیر legacy این تابع را صدا نمی‌زند (جایش Core را می‌خواند) |
| منبع پرکردن deny-set | `RabbitMqRevocationFeed` (`token-revocation-feed.ts:88`) — فقط وقتی `RABBITMQ_URL` تنظیم باشد؛ در غیر این صورت `UnwiredRevocationFeed` و posture اعلام‌شده `ttl-bound-only` است (در boot لاگ می‌شود، `token-auth.module.ts:78`) |
| لغو اعتبار اتصال‌های باز | `apply()` → `evict(userId)` → `MessagingGateway.evictRevokedUser` → بستن سوکت با کد **4401** (`messaging.gateway.ts:422`). فقط روی outcome=`applied` |
| حذف کاربر | **هیچ مسیر محصولی `User` را hard-delete نمی‌کند** (جست‌وجو در `apps/api/src`: فقط مستندات Prisma و soft-delete در blog/media). حذف ردیف فقط با دستکاری DB رخ می‌دهد و **نه `tokenVersion` را بالا می‌برد و نه رویدادی publish می‌کند** |
| بررسی هر فریم پس از handshake | خیر. گیت‌وی هویت را یک‌بار در handshake می‌گیرد (`requireState`)، و مجوز‌دهی per-call به `MessagingService` (عضویت در Core) سپرده شده است |
| TTL پذیرفته‌شده | `DEFAULT_ACCEPTED_TOKEN_MAX_TTL_SECONDS = 300` (`token-contract.ts:80`)؛ `JWT_ASYMMETRIC_ACCESS_TTL_SECONDS` پیش‌فرض برابر همان سقف است و مقدار بزرگ‌تر **در boot رد می‌شود** (`token-policy.ts:183`). TTL پیش‌فرض legacy: `JWT_EXPIRES_IN = 15m` |

### F.2. مدل تهدید و پنجرهٔ اعتماد

| سناریو | پاسخ امروز | حداکثر پنجره |
| --- | --- | --- |
| کاربر hard-delete شده + توکن معتبر + **asymmetric** + handshake جدید | **پذیرفته می‌شود** (۴۹F این را عمداً assert می‌کند، `messaging.e2e-spec.ts` — «the way this trust level defines it») | تا `exp` توکن، یعنی **≤ ۳۰۰ ثانیه** با پیش‌فرض‌ها (نه بیشتر، چون entry deny-set هم همین سقف را دارد و توکن بلندتر از سقف اصلاً mint نمی‌شود) |
| همان کاربر + **legacy** | رد می‌شود؛ `!user` → 401 روی HTTP و **4401** روی WS | صفر |
| کاربر hard-delete شده با سوکت **باز** (asymmetric) | سوکت بسته نمی‌شود (رویدادی وجود ندارد که evict کند)؛ ولی هر نوشتن/خواندن از سرویس به‌خاطر حذف عضویت‌ها 404 می‌شود | تا زمانی که کلاینت خودش ببندد یا heartbeat آن را قطع کند (۶۰–۹۰ ثانیه برای peer بی‌پاسخ؛ برای peer سالم نامحدود) |
| تغییر نقش/مجوز (مسیر محصولی) | `tokenVersion++` + publish رویداد. با `RABBITMQ_URL`: deny-set همان process بلافاصله + evict سوکت‌ها | با feed: ~صفر تا چند صد میلی‌ثانیه؛ بدون feed: ≤ ۳۰۰ ثانیه |
| چند process | با feed: همهٔ processها رویداد را می‌گیرند؛ **بدون feed: deny-set هر process خالی است** و هیچ‌کدام اعمال نمی‌کنند | ۳۰۰ ثانیه (باند TTL) |
| restart process | deny-set در حافظه از دست می‌رود | تمدید نمی‌شود: entry TTL برابر سقف TTL توکن است، پس restart عمر توکن را از `exp` خودش بیشتر نمی‌کند |

جمع‌بندی قابل‌دفاع: **پنجرهٔ اعتماد باقی‌مانده با پیش‌فرض‌های فعلی از ۳۰۰ ثانیه بیشتر نمی‌شود** و در مسیر legacy
عملاً صفر است. هر عددی بزرگ‌تر از این، نتیجهٔ بالا بردن `HR_ACCEPTED_TOKEN_MAX_TTL_SECONDS` توسط اپراتور است
(که در کد صریحاً محدود شده) یا نبود feed در چند-process.

### F.3. یافته‌های امنیتی (بدون اقدام، با ثبت)

| شناسه | یافته | شدت | وضعیت |
| --- | --- | --- | --- |
| F-728-01 | hard-delete کاربر هیچ رویداد revocation تولید نمی‌کند؛ در asymmetric trust توکن تا `exp` معتبر می‌ماند | **Medium** (باند ۳۰۰s، نه نامحدود) | **PENDING DECISION** |
| F-728-02 | سوکت باز کاربر حذف‌شده تا بسته‌شدن خودش زنده می‌ماند (بدون رویداد، هیچ eviction ای رخ نمی‌دهد)؛ فقط عملیات داده‌محور 404 می‌شوند | **Low–Medium** | **PENDING DECISION** |
| F-728-03 | اگر `RABBITMQ_URL` تنظیم نباشد، deny-set هر process خالی می‌ماند و revocation فقط با TTL اعمال می‌شود؛ posture در boot اعلام می‌شود ولی هیچ alert ای وجود ندارد | **Low** (اعلام‌شده، نه پنهان) | **PENDING DECISION** (نیاز به تصمیم عملیاتی/alerting) |
| F-728-04 | کاربر بدون `tenantId` هرگز رویداد revocation تولید نمی‌کند (با warning لاگ می‌شود) | **Low** | **PENDING DECISION** (وابسته به مدل داده) |

هیچ‌کدام از این چهار مورد در این فاز «اصلاح» نشد، چون هر چهار مورد تغییر سیاست/مدل داده می‌خواهند (§F.5).

### F.4. گزینه‌های تصمیم

#### گزینه A — حفظ سیاست فعلی (deny-set + TTL ۳۰۰s + feed اختیاری)

* **پوشش تهدید:** هر لغوی که از مسیر محصولی می‌آید (تغییر نقش/مجوز، logout)؛ و «حذف» فقط با باند TTL پوشش داده می‌شود.
* **مزایا:** هیچ تغییر کد/داده لازم نیست؛ هزینهٔ هر request صفر است (deny-set در حافظه، بدون I/O)؛ رفتار ۷.۲۷/۴۹F
  دست‌نخورده می‌ماند.
* **محدودیت‌ها:** پنجرهٔ ≤ ۳۰۰s برای کاربر حذف‌شده و برای سوکت باز؛ نیازمند تضمین عملیاتی که `RABBITMQ_URL`
  در محیط‌های چند-process تنظیم است.
* **شواهد لازم برای پذیرش آگاهانه:** تأیید مالک محصول که «۳۰۰ ثانیه دسترسی باقی‌مانده پس از حذف» قابل قبول است؛
  و اینکه در production واقعاً از `incrementTokenVersion` برای غیر‌فعال‌سازی استفاده می‌شود (یا نه).
* **ریسک در صورت شکست:** بدون feed، چند process با TTL تنها کار می‌کنند — یعنی بدترین حالت همان باند ۳۰۰s است.

#### گزینه B — لغو سریع‌تر با re-check در مرز (fail-closed)

* **ایده:** در trust=asymmetric، پیش از `accept()` در گیت‌وی (و در `JwtStrategy` برای HTTP) وجود/وضعیت کاربر در Core
  یک‌بار خوانده شود (یک SELECT ایندکس‌شده، با cache کوتاه چندثانیه‌ای).
* **پوشش تهدید:** حذف/تعلیق فوری (کاهش پنجره به طول cache، مثلاً ≤ ۵s).
* **هزینه:** بازگشت یک وابستگی Core به مسیر asymmetric که ADR-0006 §B عمداً حذف کرده بود (runtime بدون DB قابل
  استفاده نیست)؛ +۱ کوئری per handshake/request؛ cache ناسازگاری بین processها را دوباره وارد می‌کند.
* **تغییرات DB/infra:** هیچ schema؛ فقط کد + پیکر‌بندی cache. **مهاجرت API:** ندارد؛ ولی قرارداد ADR را تغییر می‌دهد
  و باید در ADR-0006 ثبت شود.
* **تست‌های لازم:** حذف کاربر → handshake بعدی 4401؛ تعلیق → 403/4401؛ دسترس‌بودن Core پایین → تصمیم fail-closed
  vs fail-open (که خودش یک تصمیم محصول است).
* **ریسک عملیاتی:** قطعی/کندی Core به‌طور مستقیم روی ورود و روی reconnect همهٔ سوکت‌ها اثر می‌گذارد.

#### گزینه C — سیاست ترکیبی (پیشنهاد مرجع برای تصمیم)

* **ایده:** (۱) مسیر محصولی «حذف/غیر‌فعال‌سازی کاربر» ساخته شود که `tokenVersion++` و publish
  `platform.revocation@v1` را تضمین کند (همان مکانیزم موجود، فقط با یک caller جدید)؛ (۲) feed در همهٔ محیط‌ها اجباری
  و پایش‌شده شود (`enforcement != ttl-and-deny-set` → alert)؛ (۳) eviction سوکت‌های باز که از قبل پیاده شده، همان لحظه
  اجرا شود. در حالت نبود feed، TTL به‌عنوان باند پشتیبان باقی می‌ماند.
* **پوشش تهدید:** حذف/تعلیق از مسیر محصولی → عملاً فوری (هم روی handshake بعدی، هم روی سوکت‌های باز با 4401)؛
  چند-process هم پوشش داده می‌شود.
* **هزینه:** یک endpoint/سرویس محصولی جدید (تصمیم مالک محصول)، الزام عملیاتی feed + alerting، و تست‌های cross-process.
* **تغییرات DB/infra:** هیچ schema جدیدی لازم نیست (deny-set همان حافظه + رویداد موجود)؛ فقط الزام `RABBITMQ_URL` و
  پایش. در صورت نیاز به persistence، گزینهٔ بزرگ‌تری است که **باید جداگانه تصویب شود**.
* **مهاجرت/API:** حذف فیزیکی کاربر باید یا ممنوع شود (فقط deactivate) یا از این مسیر عبور کند.
* **تست‌های لازم:** حذف کاربر → 4401 روی سوکت باز + refusal روی handshake بعدی؛ هم‌زمانی دو process؛ شکست publish →
  رفتار TTL؛ idempotency رویداد تکراری.
* **ریسک عملیاتی:** race بین commit و publish (رویداد پس از commit منتشر می‌شود ✓)؛ اگر publish شکست بخورد،
  باند TTL پشتیبان است ولی پنجرهٔ ۳۰۰s برمی‌گردد و باید شمارش/alert داشته باشد.

**توصیهٔ فنی (نه فعال‌سازی):** گزینهٔ C کمترین شکاف را با کمترین تغییر در مدل اعتماد ADR فراهم می‌کند، چون هیچ خواندی
از Core به مسیر asymmetric اضافه نمی‌کند و از مکانیزم موجود (رویداد + deny-set + eviction) استفاده می‌کند. انتخاب
نهایی **مالک محصول/معماری** است و در این فاز **اعمال نشد**.

### F.5. چیز‌هایی که عمداً تغییر نکرد

| مورد | وضعیت |
| --- | --- |
| TTL (`HR_ACCEPTED_TOKEN_MAX_TTL_SECONDS`, `JWT_ASYMMETRIC_ACCESS_TTL_SECONDS`) | دست‌نخورده |
| رفتار revocation، deny-set، سقف entryها | دست‌نخورده |
| الگوریتم/کلید‌ها/trust model | دست‌نخورده |
| schema یا storage جدید | اضافه نشد |
| سوکت/نشست واقعی | هیچ‌کدام terminate نشد |
| تست‌های امنیتی موجود | هیچ‌کدام شل نشدند؛ ۴۹F رفتار دو posture را صریح assert می‌کند (بدون تغییر) |
| endpoint حذف/غیر‌فعال‌سازی کاربر | ساخته نشد (نیازمند تصمیم محصول) |

---

## G. Regression

### G.1. رکورد اجرا‌ها (فرمان، cwd، run ID، exit code، شمارش)

| # | فرمان | cwd | run ID | exit | pass/fail/skip | strict | warnOnly | DB | API |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| ۱ | `npm run test:e2e:messaging-49f --workspace=apps/api` | ریشهٔ مخزن | `messaging-49f-deployment-20261029T172418-233918` | 0 | 79/0/0 | ✓ | ✗ | واقعی: `core_db_p728iso` | app درون‌process روی پورت گذرا؛ API مشترک دست‌نخورده |
| ۲ | `node .tmp-p728-drive.cjs` (deployment) | ریشهٔ مخزن | `…-deployment-20261029T171801-9b75c1` | 0 | 79/0/0 | ✓ | ✗ | همان | همان |
| ۳ | `node .tmp-p728-drive.cjs --trust=legacy` | ریشهٔ مخزن | `…-legacy-20261029T171843-36dc7d` | 0 | 79/0/0 | ✓ | ✗ | همان | همان |
| ۴ | `node scripts/run-messaging-49f.cjs --harness-only` | `apps/api` | `…-deployment-20261029T172355-970928` | 0 | 17/0/0 | ✓ | ✗ | هیچ (DB لمس نشد) | ندارد |
| ۵ | `--specs=test/messaging-tenant-isolation.e2e-spec.ts` (با `E2E_49F_DATABASE=core_db_p726iso`) | ریشهٔ مخزن | `s12-isolation-deployment-20261029T172033-e83553` | 0 | 35/0/0 | ✓ | ✗ | `core_db_p726iso` (DB خودِ آن suite) | همان |
| ۶ | همان بدون نام DB درست (اجرای اول) | ریشهٔ مخزن | `s12-isolation-deployment-20261029T171957-c14d68` | 1 | 0/35/0 | ✓ | ✗ | refusal خودِ suite (بدون نوشتن) | — |
| ۷ | `node .tmp-p728-jest-run.cjs gateway-registry apps/api …` | `apps/api` | — | 0 | 102/0/0 | ✓ | ✗ | mock (unit) | ندارد |
| ۸ | `… jwt-guard apps/api …` | `apps/api` | — | 0 | 5/0/0 | ✓ | ✗ | mock | ندارد |
| ۹ | `… token-contract apps/api …` (۸ فایل) | `apps/api` | — | 0 | 179/0/0 | ✓ | ✗ | mock | ندارد |
| ۱۰ | `… web-messaging-socket apps/web …` | `apps/web` | — | 0 | 43/0/0 | ✓ | ✗ | mock | ندارد |

همهٔ اجرا‌ها با strict diagnostics انجام شد؛ در هیچ‌کدام `warnOnly` استفاده نشد. جزئیات ماشین‌خوان:
`.tmp-p728-evidence/summary.json` و `.tmp-p728-evidence/regression/*.json`.

اجرای تأییدی نهایی، پس از تمام ویرایش‌های مستندات و runner: `final2-deployment-20261029T173310-65b07e` →
**79/79، exit 0**. جمع شواهد نهایی: **۲۳ run ثبت‌شده** (۱۹ در حالت suite، ۴ harness-only)، ۶ run موفق suite،
۱۰ refusal، و ۳۲۹/۳۲۹ تست regression.

### G.2. تفکیک baseline از regression

| مورد | تفسیر |
| --- | --- |
| ۵ خطای TypeScript | **از پیش موجود** (در ۷.۲۷ نیز ثبت شده بود). در این فاز رفع شد؛ هیچ تست معتبری برای سبز شدن حذف نشد |
| ۳۵ خطای S12 در اجرای اول | **regression نیست**: گارد خود سوئیت مقصد را رد کرد (`core_db_p726iso` می‌خواهد). با مقصد درست ۳۵/۳۵ سبز |
| ۲ شکست میانی harness-only | **مصنوعی و مورد انتظار**: ts-jest در حالت strict کد را رد کرد (نبود export / نقض constraint) — همان رفتار مطلوب §A |
| تست «آپلود واقعی attachment» | در این محیط **اجرا نشد** (object storage در دسترس نبود) و تست خودش skip می‌کند — `NOT RUN` در §I |
| بقیهٔ ۴۹F | ۵۵ تست قبلی دست‌نخورده سبز؛ ۷ تست جدید teardown اضافه شد (۶۲ تست e2e + ۱۷ harness = ۷۹) |

---

## H. Git و WIP

### H.1. ممیزی پایانی

| مورد | قبل از فاز | بعد از فاز |
| --- | --- | --- |
| شاخه | `ui-redesign` | `ui-redesign` (بدون تغییر) |
| HEAD | `6ebdb4c` | `6ebdb4c` (بدون commit) |
| staged | 0 | 0 |
| modified | 281 | **283** (+۲: `package.json` ریشه و `apps/api/package.json`) |
| untracked | 872 | **882** (+۱۰ entry: فایل‌های جدید این فاز، دایرکتوری `test/support/` و دایرکتوری شواهد) |

### H.2. فایل‌های این فاز

| فایل | نوع | توضیح |
| --- | --- | --- |
| `apps/api/test/messaging.e2e-spec.ts` | modified (از ۷.۲۷ هم modified بود) | رفع ۵ خطای type، استفاده از harness registry، `afterAll` محافظت‌شده، ۷ تست teardown |
| `docs/reports/PHASE_49F_MESSAGING_CONTRACT.md` | modified (از ۷.۲۷ هم modified بود) | افزودن amendment ۷.۲۸ (فرمان اجرا + teardown) |
| `apps/api/package.json` | modified **جدید** | سه اسکریپت تست ۴۹F |
| `package.json` | modified **جدید** | یک passthrough برای ۴۹F |
| `apps/api/scripts/run-messaging-49f.cjs` | untracked (جدید) | runner ایزوله (۷۶۲ خط) |
| `apps/api/jest-messaging-49f.config.js` | untracked (جدید) | پیکر‌بندی strict اختصاصی ۴۹F (۵۴ خط) |
| `apps/api/test/support/messaging-socket-harness.ts` | untracked (جدید) | registry + harness (۴۳۲ خط) |
| `apps/api/test/support/messaging-socket-harness.spec.ts` | untracked (جدید) | ۱۷ تست DB-free (۳۵۴ خط) |
| `docs/reports/PHASE-7.28-TEST-HARNESS-TRUST-BOUNDARY.md` | untracked (جدید) | همین گزارش |
| `.tmp-p728-*`، `.tmp-p728-evidence/**` | untracked (جدید) | harnessهای اجرا و شواهد |

**product code: هیچ فایلی زیر `apps/api/src` یا `apps/web/src` تغییر نکرد** (شاهد: فهرست بالا).

### H.3. دستورات Git ممنوع

`git add`، `git commit`، `git push`، `git stash`، `git reset`، `git checkout`، `git clean` — **هیچ‌کدام اجرا نشد**.
تنها دستورات Git به‌کاررفته، خواندنی بودند: `rev-parse`، `status --short`، `diff --cached --name-only`، `ls-files`.
تغییرات WIP قبلی (۲۸۱ فایل modified و ۸۷۲ untracked) دست‌نخورده باقی ماند.

### H.4. یک نکتهٔ صداقتی دربارهٔ شواهد ۷.۲۶

`apps/api/test/messaging-tenant-isolation.e2e-spec.ts` **خودش** در پایان هر اجرا فایل
`.tmp-p726-evidence/s12-tenant-isolation.json` را می‌نویسد (`e2e-spec`، خطوط ۵۰۵–۵۰۸). اجرای regression این
سوئیت در همین فاز، آن فایل را با یک manifest تازه باز‌نویسی کرد — این رفتار خودِ سوئیت است، نه پاک‌سازی من.
محتوای جدید همان schema است و verdict آن **PASS** با ۱۲ negative probe و صفر leak است؛ اجرای جدید روی همان
`core_db_p726iso` و همان posture `asymmetric-rs256` انجام شد. سایر فایل‌های `.tmp-p726-evidence/` (۱۱ فایل دیگر)
و **تمام** `.tmp-p727-evidence/` دست‌نخورده‌اند (mtime آن‌ها پیش از شروع این فاز است).

### H.5. یک اثر جانبی محیطی (ثبت‌شده، نه پنهان)

نوشتن فایل‌های تست/اسکریپت زیر `apps/api/` باعث شد watcher موجود (`nest start --watch`، فرزند `pm2`)
سرویس API توسعه را یک‌بار خودش restart کند (PID فرزند جدید: ۱۴۲۴۰، شروع 20:36 محلی). این همان رفتاری است که
فاز ۷.۲۷ هم ثبت کرد؛ **هیچ سرویسی توسط این فاز stop/start/restart نشد**، `pm2` والد دست‌نخورده است و پورت‌های
`13001` (API) و `3000` (web) در پایان فاز در حال سرویس‌دهی هستند. هیچ process orphan ای از اجرا‌های این فاز باقی نمانده
(بررسی `Win32_Process`: هیچ `node.exe` مربوط به jest/runner با زمان شروع در بازهٔ فاز وجود ندارد).

---

## I. موارد باقی‌مانده

### I.1. `PENDING DECISION` (تصمیم محصول/معماری — بدون تغییر در این فاز)

| شناسه | موضوع | گزینه‌ها |
| --- | --- | --- |
| F-728-01 | پنجرهٔ ≤ ۳۰۰s برای توکن کاربر hard-delete شده در asymmetric trust | A (پذیرش آگاهانه) / B (re-check در مرز) / C (مسیر محصولی حذف + feed اجباری) — §F.4 |
| F-728-02 | سوکت باز کاربر حذف‌شده بسته نمی‌شود | بخشی از همان تصمیم؛ گزینهٔ C این را با eviction موجود پوشش می‌دهد |
| F-728-03 | الزام و پایش `RABBITMQ_URL` (بدون feed: `ttl-bound-only`) | تصمیم عملیاتی: اجباری‌کردن + alert روی posture |
| F-728-04 | کاربر بدون `tenantId` رویداد revocation تولید نمی‌کند | تصمیم مدل داده (آیا کاربر بدون tenant مجاز است؟) |

### I.2. `NOT RUN` (اجرا نشد، با دلیل)

| مورد | دلیل |
| --- | --- |
| مسیر واقعی آپلود attachment (multipart → MinIO → download) | object storage در این محیط از دید سوئیت در دسترس نبود؛ تست خودش با warning skip می‌کند. مسیر **binding** پیوست کاملاً با ردیف‌های مستقیم تست شده است (۵ تست) |
| `npm run test:e2e` سراسری پروژه | عمداً اجرا نشد: `.env.e2e` به پروکسی `:5545` اشاره دارد که به کلاستر **staging** فوروارد می‌کند و `test/global-setup.ts` همهٔ دیتابیس‌های owner را migrate/seed می‌کند. اجرای آن روی این ماشین نقض قواعد حفاظت محیط است |
| تست رفتار cross-process روی feed واقعی | نیازمند broker (`RABBITMQ_URL`)؛ در این محیط feed «unwired» است. منطق registry/feed در سطح unit پوشش داده شد (بخشی از ۱۷۹ تست) |
| توقف کنترل‌شدهٔ runner با SIGINT در میانهٔ اجرا | برای اجتناب از کشتن نیمه‌کارهٔ یک suite واقعی، فقط مسیر «سقف زمانی» پیاده و مطالعه شد؛ هیچ run به آن نرسید (شاهد: `timedOut: false` در همهٔ metaها) |

### I.3. موارد پیگیری (خارج از دامنهٔ این فاز)

| مورد | توضیح |
| --- | --- |
| ۶ اسکریپت قدیمی که هنوز `Prisma` را از `@prisma/client` می‌گیرند | `calendar`، `correspondence`، `hr`، `support`، `surveys`، `users-directory` — همان خطای نهفتهٔ type؛ با همان اصلاح یک‌خطی قابل رفع است ولی خارج از دامنهٔ ۴۹F |
| خطای از پیش موجود `report-export-presentation.spec.ts:328` (`openCount` گم‌شده) | فقط وقتی spec ها در یک `tsc` گنجانده شوند دیده می‌شود؛ `tsconfig.json` پروژه آن‌ها را exclude می‌کند |
| `MSGU25-…-25k` | طبق ۷.۲۶ تعیین‌تکلیف شده؛ در این فاز هیچ پاک‌سازی/باز‌نویسی انجام نشد |
| داده‌های ۷.۲۷ (`core_db_p727`، `.tmp-p727-evidence/`) | دست‌نخورده. DB جدید ۷.۲۸ (`core_db_p728iso`) کاملاً جدا است |

### I.4. `BLOCKED`

هیچ موردی `BLOCKED` نیست: هر سه بخش فنی با اجرای واقعی بسته شد و بخش چهارم به تصمیم مستند رسید.

---

## Appendix — نقشهٔ شواهد و بازتولید

### A.1. مسیر‌ها

| مسیر | محتوا |
| --- | --- |
| `.tmp-p728-evidence/49f/<runId>/meta.json` | هدف، کلاستر، posture، PID، exit code، شمارش، وضعیت پس از اجرا |
| `.tmp-p728-evidence/49f/<runId>/jest-results.json` | خروجی `--json` Jest |
| `.tmp-p728-evidence/49f/<runId>/{jest.out,jest.err}.log` | لاگ کامل همان run |
| `.tmp-p728-evidence/summary.json` | جمع‌بندی همهٔ runها + regressionها |
| `.tmp-p728-evidence/target-safety.json` | ماتریس refusal/allow مقصد |
| `.tmp-p728-evidence/regression/*.json` + `*.log` | چهار اجرای regression |
| `.tmp-p728-drive.cjs` | driver که runner را اجرا و خروجی را در `.tmp-p728-drive.log` ثبت می‌کند |
| `.tmp-p728-jest-run.cjs` | driver اجرای یک Jest دلخواه با cwd مشخص |
| `.tmp-p728-envprobe.cjs` | اندازه‌گیری مکانیزم A4 (پرینت فقط نام/طول) |
| `apps/api/.tmp-p728-tsconfig-49f.json` | tsconfig بازتولید ۵ خطا با تنظیمات strict پروژه |

### A.2. بازتولید

```bash
# 1) strict type-check سوئیت
node node_modules/typescript/bin/tsc -p apps/api/.tmp-p728-tsconfig-49f.json     # exit 0

# 2) تست‌های DB-free harness
npm run test:e2e:messaging-49f:harness --workspace=apps/api                     # 17/17

# 3) اعتبار‌سنجی مقصد بدون نوشتن
E2E_49F_ACCEPT_CLUSTER=<pg_control_system id> \
  node apps/api/scripts/run-messaging-49f.cjs --check-target                     # exit 0

# 4) ساخت/مهاجرت DB ایزوله
E2E_49F_ACCEPT_CLUSTER=<id> npm run test:e2e:messaging-49f:prepare --workspace=apps/api

# 5) اجرای سوئیت در هر دو posture
E2E_49F_ACCEPT_CLUSTER=<id> npm run test:e2e:messaging-49f --workspace=apps/api
E2E_49F_ACCEPT_CLUSTER=<id> node apps/api/scripts/run-messaging-49f.cjs --trust=legacy

# 6) regression مرتبط
node .tmp-p728-jest-run.cjs gateway-registry apps/api src/messaging/messaging.gateway.spec.ts src/messaging/connection-registry.spec.ts
node .tmp-p728-jest-run.cjs jwt-guard apps/api src/auth/guards/jwt-auth.guard.spec.ts
node .tmp-p728-jest-run.cjs token-contract apps/api src/platform/auth/token-policy.spec.ts src/platform/auth/token-issuer.spec.ts src/platform/auth/token-verifier.spec.ts src/platform/auth/token-revocation.spec.ts src/platform/auth/token-revocation-feed.spec.ts src/platform/auth/token-keyset.spec.ts src/platform/auth/token-jwks.spec.ts src/platform/auth/token-signing-keys.spec.ts
node .tmp-p728-jest-run.cjs web-messaging-socket apps/web src/lib/__tests__/messaging-socket.spec.ts
```

### A.3. جمع‌بندی یک‌خطی

آزمون ۴۹F امروز **قابل‌اعتماد** است (strict، ایزوله، با teardown اثبات‌شده و ۱۰ refusal واقعی)،
تصمیم امنیتی **آماده و مستند** است (پنجرهٔ ≤ ۳۰۰s، سه گزینه، چهار یافته)، و **هیچ سیاست اعتماد یا کد
تولیدی برای سبزکردن تست تغییر نکرد**.