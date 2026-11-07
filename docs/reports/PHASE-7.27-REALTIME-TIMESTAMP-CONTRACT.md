# Phase 7.27 — قرارداد Realtime و Timestamp

> **دامنه:** ریشه‌یابی و رفع رگرسیون ۴۹F در WebSocket (مرحله A) و سپس تثبیت قرارداد `timestamp(3)` و
> timezone (مرحله B). دو مرحله با شواهد، تست و فایل‌های مستقل ثبت شده‌اند.
>
> **مخزن:** `E:\Ariya-Dev` — شاخه `ui-redesign` — `HEAD 6ebdb4c`
> **تاریخ اجرا:** 2026-10-29 (UTC)، بازهٔ 16:00–16:30Z
> **گزارش قبلی (بدون تغییر):** `docs/reports/PHASE-7.25-MESSAGING-ACCEPTANCE.md`
> **شواهد این فاز:** `.tmp-p727-evidence/realtime/` و `.tmp-p727-evidence/timestamp/`

---

## A. خلاصهٔ مدیریتی

| مورد | وضعیت |
| --- | --- |
| Realtime 49F (کل ۵۵ مورد) | **PASS** — ۵۵/۵۵ در وضعیت اعتماد deployment و ۵۵/۵۵ در وضعیت legacy |
| Timestamp contract | **PASS** — بدون تغییر schema و بدون تغییر کد محصول |
| tenant isolation (S12) | **PASS** — ۳۵/۳۵ |
| gateway + connection registry (unit) | **PASS** — ۱۰۲/۱۰۲ |
| JwtAuthGuard (unit) | **PASS** — ۵/۵ |
| web socket client (frontend) | **PASS** — ۴۳/۴۳ |

**نتیجهٔ اصلی:** رگرسیون ۴۹F **در محصول نبود**. هیچ فایلی از کد اجرایی API یا frontend تغییر نکرد.
علت، دو نقص مستقل در سوئیت آزمون و دو نقص در harness فاز ۷.۲۶ بود؛ هر چهار مورد با شاهد مستقیم
اثبات و اصلاح شده‌اند (بند B.2).

**محدودیت‌ها (کامل در بند H):** سوئیت ۴۹F پنج خطای نوع از پیش موجود دارد و با تنظیم سخت‌گیرانهٔ ts-jest
اجرا نمی‌شود (با `diagnostics: warnOnly` اجرا شد)؛ teardown این سوئیت هنگام شکست انبوه ناقص می‌ماند؛ و
وضعیت اعتماد برای هر اجرا باید صریح انتخاب شود (`P727_TRUST`).

---
## B. مرحله A — ریشه‌یابی Realtime 49F

### B.1. وضعیت baseline (پیش از اصلاح)

| اجرا | محیط | نتیجه |
| --- | --- | --- |
| نسخهٔ موجود سوئیت (`git show HEAD:apps/api/test/messaging.e2e-spec.ts`) | DB یک‌بارمصرف `core_db_p727`، وضعیت deployment | **42/55** — exit 1 |
| همان اجرا در فاز ۷.۲۶ (برای مقایسه) | `.tmp-p726-legacy-results.json` | 42/55 — همان ۱۳ خطا |

۱۳ خطای baseline:

- **۱۲ مورد** `Error: Timed out waiting for 'connection.ready'` — همهٔ آزمون‌های سوکت که با
  `openSocket(...)` + `waitFor('connection.ready')` شروع می‌شوند.
- **۱ مورد** `expect(received).toEqual(expected)` در آزمون presence.

آزمون‌های 4401 (بدون توکن، امضای نامعتبر، audience غلط، منقضی) در همان اجرا **سبز** بودند؛ یعنی
gateway واقعاً اجرا می‌شد و handshake را رد می‌کرد.

### B.2. علت ریشه‌ای (چهار مورد مستقل)

**A1 — توکن سوئیت با وضعیت اعتماد deployment نمی‌خواند (علت ۱۲ timeout).**

سوئیت با `jwt.sign(..., jwtSecret)` توکن **HS256** می‌ساخت. این deployment پس از Phase 51-HR-ARCH-3A /
7.25 تنها **RS256** می‌پذیرد. شاهد مستقیم از اجرای تشخیصی
(`.tmp-p727-evidence/realtime/realtime-diag-hmac.meta.json` و لاگ همان اجرا):

```json
"verifier": { "accepted": false, "name": "TokenRejectedError",
              "message": "This deployment accepts RS256 only; the token declares \"HS256\"." },
"handshake": { "close": { "code": 4401, "reason": "Authentication failed" },
               "frames": [ { "event": "error", "data": { "message": "Authentication failed" } } ] }
```

یعنی سرور **درست** رفتار کرد: handshake را با 4401 بست و هرگز `connection.ready` نفرستاد. اما harness
تنها بلد بود ۵ ثانیه منتظر یک frame بماند و «رد شدن» را «نرسیدن» گزارش کرد. **این timeout نشانهٔ
سلامت احراز هویت بود، نه نقص آن.**

**A2 — شکل presence قدیمی شده بود (علت خطای shape).**

`presenceFor` از زمان دائمی‌شدن last-seen این ساختار را برمی‌گرداند:

```ts
{ userId: string; status: 'online' | 'offline'; lastSeenAt: Date | null }
```

اما assertion با `expect.arrayContaining([{ userId, status }])` **کل آبجکت** را مقایسه می‌کرد؛
`toEqual` فیلد اضافیِ تعریف‌شده را خطا می‌داند. پس فیلد `lastSeenAt` — که `PresenceEntry` در
`apps/web/src/lib/messaging-api.ts` و مهاجرت `20261028140000_user_last_seen_at` آن را بخشی از قرارداد
می‌دانند — آزمون را شکسته بود، نه وضعیت حضور.

**A3 — نقص harness فاز ۷.۲۶: مقدار چندخطی `JWT_SIGNING_KEYS` بریده می‌شد.**

لانچر ۷.۲۶ مقدار را با `^JWT_SIGNING_KEYS=(.*)$` می‌خواند، در حالی که این مقدار در `apps/api/.env`
**دو خط فیزیکی** است. نتیجه: JSON ناقص → `TokenPolicyError` در `beforeAll` → کل سوئیت ۰/۵۵.
شاهد: `.tmp-p726-regression-results.json` (۵۵ failed / ۵۵ با
`JWT_SIGNING_KEYS must be a non-empty JSON array`).

**A4 — نقص harness فاز ۷.۲۶: حالت «legacy» هرگز legacy نبود.**

کلاینت تولید‌شدهٔ Prisma در **هر** `new PrismaClient()` فایل `apps/api/.env` را روی `process.env`
اعمال می‌کند (مکانیزمی که در `docs/PHASE-GAP-ENV-PREFLIGHT.md`، سطر «Prisma Client, at import time»
مستند شده است). اندازه‌گیری مستقیم:

```
start=false  after require=true  after delete=false  after new PrismaClient()=true
```

پس withheld کردن کلید‌ها در محیط فرزند بی‌اثر بود و **هر دو حالت** توکن در ۷.۲۶ عملاً همان اجرای
asymmetric بودند — که توضیح می‌دهد چرا نتیجه در «هر دو حالت» یکسان دیده شد. این ادعا در گزارش حاضر
تصحیح شده است.

### B.3. چرا ۱۲ آزمون به timeout می‌رسیدند (زنجیرهٔ دقیق)

1. `openSocket` واقعاً `open` می‌شد (پس handshake در لایهٔ HTTP رد نشد).
2. `MessagingGateway.handleConnection` توکن را به `TokenVerifier` می‌داد و verifier آن را به دلیل
   الگوریتم رد می‌کرد.
3. `reject()` یک frame با نام `error` می‌فرستاد و socket را با کد **4401** می‌بست.
4. `waitFor('connection.ready')` هیچ‌گاه پاسخ نمی‌گرفت؛ پس از ۵ ثانیه reject می‌شد.
5. چون socket بسته شده بود، assertionهای بعدی هرگز اجرا نمی‌شدند و هر آزمون یک timeout ثبت می‌کرد.

هیچ‌کدام از این مراحل شامل «گم شدن frame»، «race در ثبت اتصال» یا «اتصال به process/پورت اشتباه»
نبود: هر سوئیت اپ خودش را روی پورت ۰ می‌سازد (`await app.listen(0, '127.0.0.1')`) و به همان متصل
می‌شود؛ تنها یک listener روی ۱۳۰۰۱ وجود دارد و آن هم هیچ نقشی در این آزمون‌ها ندارد.

### B.4. اصلاحات انجام‌شده (بدون تغییر کد محصول)

| # | فایل | تغییر | چرا حداقلی است |
| --- | --- | --- | --- |
| 1 | `apps/api/test/messaging.e2e-spec.ts` | لایهٔ minting آگاه به وضعیت اعتماد: در deployment توکن از `TokenIssuer` خودِ اپ (RS256 با `tid`/`ver`/`perm`) و در legacy با HS256 + `tokenVersion` | قرارداد تولید توکن عوض نشد؛ فقط آزمون از همان مسیر تولید واقعی استفاده می‌کند |
| 2 | همان | assertion درست در ابتدای `beforeAll`: `policy.acceptedAlgorithm` باید با وضعیت انتخاب‌شده بخواند | اختلاف «توکنِ آزمون ↔ وضعیت اپ» که منشأ ۱۲ timeout بود، از این پس بلند و در بوت شکست می‌خورد |
| 3 | همان | دو آزمون handshake آگاه به وضعیت: `ver` بالاتر و کاربر حذف‌شده در legacy → 4401، در deployment → اتصال (چون claims مرجع‌اند) | هیچ assertionی حذف نشد؛ رفتار هر دو وضعیت صریحاً pin شد |
| 4 | همان | آزمون presence: key set دقیق هر ردیف + وضعیت همهٔ اعضا + `lastSeenAt === null` برای عضو متصل | قرارداد دقیق‌تر از قبل pin شده، نه سست‌تر |
| 5 | `docs/reports/PHASE_49F_MESSAGING_CONTRACT.md` | یادداشت تاریخ‌دار: handshake امروز از `TokenVerifier` پلتفرم عبور می‌کند و دو سطح اعتماد دارد | قرارداد منجمد باز‌نویسی نشد؛ فقط مرز اعتماد به‌روز شد |
| 6 | `.tmp-p727-run.cjs` (harness) | خواندن `.env` با `dotenv.parse`، پرچم‌های `--trust` / `--db` / `--evidence`، مسیر مطلق config | نقص A3 (بریدن مقدار چندخطی) رفع شد |
| 7 | `apps/api/.tmp-p727-jest-messaging.json` | config تک‌سوئیتی برای ۴۹F | سوئیت‌های دیگر ناخواسته اجرا نشوند |

**هیچ فایلی از `apps/api/src/**` یا `apps/web/src/**` تغییر نکرد** (تأیید در بند G).

### B.5. فایل‌های تغییرکرده در مرحله A

- `apps/api/test/messaging.e2e-spec.ts` (tracked — بنابراین در `git status` به‌صورت `M` دیده می‌شود)
- `docs/reports/PHASE_49F_MESSAGING_CONTRACT.md` (tracked — `M`)
- فایل‌های موقت untracked: `.tmp-p727-run.cjs`، `apps/api/.tmp-p727-jest-messaging.json`،
  `apps/api/.tmp-p727/*` (تشخیصی، baseline مادی‌شده با `git show`، configهای jest)

### B.6. نتیجهٔ اجرای واقعی (پس از اصلاح)

| اجرا | وضعیت اعتماد | نتیجه | exit |
| --- | --- | --- | --- |
| `realtime-49f-fixed-deployment` | deployment (RS256) | **55/55** | 0 |
| `realtime-49f-fixed-deployment-run2` | deployment (RS256) | **55/55** | 0 |
| `realtime-49f-fixed-legacy` | legacy (HS256 + DB re-read) | **55/55** | 0 |

اجرای دوم عمداً تکرار شد تا نشان دهد teardown در مسیر سبز کامل است: پس از آن، DB یک‌بارمصرف
`0 tenants / 0 users / 0 conversations / 0 messages / 0 attachments / 0 notifications` داشت.

### B.7. تست‌های احراز هویت، tenant و regression

| سوئیت | نتیجه | چه چیزی را تضمین می‌کند |
| --- | --- | --- |
| `messaging.e2e-spec.ts` (۵۵) | 55/55 | ۴ حالت 4401 در **هر دو** وضعیت اعتماد، رد subscribe غیر‌مجاز، عدم نشت بین tenant، presence فقط برای اعضا |
| `messaging-tenant-isolation.e2e-spec.ts` (S12) | 35/35 | ۱۲ probe منفی، صفر نشت (روی `core_db_p726iso`) |
| `messaging.gateway.spec.ts` + `connection-registry.spec.ts` | 102/102 | ترتیب register→emit، heartbeat، eviction، fan-out |
| `jwt-auth.guard.spec.ts` | 5/5 | عبور context غیر HTTP بدون دور زدن احراز هویت HTTP |
| `apps/web/src/lib/__tests__/messaging-socket.spec.ts` | 43/43 | قرارداد client سوکت، از جمله `connection.ready` و `presence.changed` |

### B.8. مسیر شواهد مرحله A

`.tmp-p727-evidence/realtime/` شامل:

- `phase-a-summary.json` — خلاصهٔ ماشین‌خوان از چهار علت ریشه‌ای، اجرا‌ها، regressionها و cleanup
- `realtime-49f-baseline.meta.json` + `.results.json` (baseline 42/55 با فهرست ۱۳ خطا)
- `realtime-49f-fixed-deployment{,-run2}`، `realtime-49f-fixed-legacy`
- `realtime-s12-isolation.*`، `realtime-diag-hmac.*`

---

## C. مرز مراحل (Phase A → Phase B)

مرحله A در **2026-10-29T16:12Z** (پس از اجرای `realtime-49f-fixed-legacy` و ثبت شواهد) بسته شد.
تا آن لحظه، وضعیت realtime تثبیت‌شده بود:

- سه اجرای 55/55 (دو deployment + یک legacy)، exit code صفر
- S12: 35/35، unit: 102/102، guard: 5/5، web socket: 43/43
- صفر تغییر در کد محصول؛ تنها دو فایل tracked: سوئیت ۴۹F و سند قرارداد ۴۹F

**پس از این مرز، هیچ فایل realtime دوباره تغییر نکرد.** همهٔ تغییرات مرحله B فقط در مسیر شواهد
(`.tmp-p727-evidence/timestamp/`) و یک spec موقت جدید (`.tmp-p727/timestamp-contract.spec.ts`) است،
بنابراین اگر در آینده رگرسیونی در قرارداد زمانی دیده شود، ریشه‌اش در مرحلهٔ B است و برعکس.

---

## D. مرحله B — قرارداد Timestamp

### D.1. نوع فیزیکی ستون‌ها (از `information_schema`، فقط‌خواندنی)

| ستون | `data_type` | `datetime_precision` | nullable |
| --- | --- | --- | --- |
| `User.lastSeenAt` | `timestamp without time zone` | 3 | YES |
| `Message.createdAt` | `timestamp without time zone` | 3 | NO |
| `ConversationMember.lastReadAt` | `timestamp without time zone` | 3 | YES |
| `Conversation.lastMessageAt` | `timestamp without time zone` | 3 | YES |

یعنی همان چیزی که در گزارش قبلی `timestamp(3)` نامیده شده بود: **بدون timezone، با دقت میلی‌ثانیه.**

### D.2. نگاشت Prisma

| مدل | Prisma | DDL |
| --- | --- | --- |
| `User.lastSeenAt` | `DateTime?` | `ALTER TABLE "User" ADD COLUMN "lastSeenAt" TIMESTAMP(3);` (مهاجرت `20261028140000_user_last_seen_at`) |
| `Message.createdAt` | `DateTime` | `timestamp(3)` |
| `ConversationMember.lastReadAt` | `DateTime?` | `timestamp(3)` |
| `Conversation.lastMessageAt` | `DateTime?` | `timestamp(3)` |

`DateTime` در Prisma معنایش **instant** است و برای ستون بدون timezone، مقدار را به‌صورت **UTC**
می‌نویسد و می‌خواند. این ادعا در بند‌های D.4 و D.5 اندازه‌گیری شده است، نه فرض.

### D.3. قرارداد API و WebSocket

- **HTTP:** هر Date در بدنهٔ JSON به `toISOString()` تبدیل می‌شود، یعنی
  `2026-03-21T21:30:42.123Z` — ISO-8601 با نشانگر `Z` و میلی‌ثانیه. نمونهٔ زنده از process در حال اجرا:
  `GET /api/v1/ready` پاسخ می‌دهد `"timestamp":"2026-10-29T16:28:47.154Z"`.
- **WebSocket:** `presence.changed` **هیچ timestampی ندارد**؛ payload آن دقیقاً `{ userId, status }` است
  (شاهد: `ws-utc.json` → `presenceChangedPayloadKeys = ["status","userId"]`). پس برای last-seen
  «قرارداد دوم» وجود ندارد که بتواند با HTTP اختلاف پیدا کند.
  زمان‌هایی که از سوکت عبور می‌کنند (`message.created.createdAt`، `conversation.updated.lastMessageAt`)
  از همان رشتهٔ ISO-Z استفاده می‌کنند؛ اندازه‌گیری: `message.created.createdAt` برابر
  `2026-10-29T16:25:45.262Z` و متن ستون برابر `2026-10-29 16:25:45.262` — همان لحظه، تا میلی‌ثانیه.
- **Frontend:** `new Date(iso)` و سپس `Intl.DateTimeFormat('fa-IR')` / `toLocaleDateString('fa-IR')`؛
  هیچ جمع/تفریق دستی offset وجود ندارد (`apps/web/src/lib/messaging-api.ts` تابع `formatMessageTime`
  و `CoreMessagesView.tsx`). مقایسهٔ read receipt نیز بر همان قرارداد است:
  `new Date(lastReadAt) >= new Date(createdAt)` — مقایسهٔ لحظه‌ها، نه رشته‌ها.

### D.4. آزمون A/B — رفت‌وبرگشت DB/API با `TZ=UTC`

مقدار مصنوعی و قطعی: `2026-03-21T21:30:42.123Z` (در تهران = `2026-03-22 01:00:42.123`؛ هم تاریخ و هم
ساعت متفاوت است تا تفسیر غلط دیده شود). process نوشتن و process خواندن **دو process مستقل** بودند
(`P727_TS_PHASE=write|read`).

| مرحله | process | مقدار |
| --- | --- | --- |
| ورودی | pid 20264، `TZ=UTC` | `2026-03-21T21:30:42.123Z` |
| متن ستون (`to_char`) | — | `2026-03-21 21:30:42.123` |
| خواندن Prisma | pid 20264 | `2026-03-21T21:30:42.123Z` |
| خواندن Prisma (process تازه) | pid 13340، `TZ=UTC` | `2026-03-21T21:30:42.123Z` |
| پاسخ API (`presence.lastSeenAt`) | pid 13340 | `2026-03-21T21:30:42.123Z` |
| خواندن naive با `pg` | pid 13340 | `2026-03-21T21:30:42.123Z` (اختلاف ۰ ثانیه) |

### D.5. آزمون C — همان instant در `TZ=Asia/Tehran`

| مرحله | process | مقدار |
| --- | --- | --- |
| ورودی | pid 4212، `TZ=Asia/Tehran` | `2026-03-21T21:30:42.123Z` |
| متن ستون (`to_char`) | — | `2026-03-21 21:30:42.123` — **دقیقاً مثل UTC** |
| خواندن Prisma | pid 4212 | `2026-03-21T21:30:42.123Z` |
| خواندن Prisma (process تازه) | pid 13956، `TZ=Asia/Tehran` | `2026-03-21T21:30:42.123Z` |
| پاسخ API | pid 13956 | `2026-03-21T21:30:42.123Z` — **بدون تغییر** |
| خواندن naive با `pg` | pid 13956 | `2026-03-21T18:00:42.123Z` → اختلاف **−12600 ثانیه** |

جمع‌بندی ماشین‌خوان (`phase-b-summary.json`):
`identicalColumnText = true`، `identicalApiInstant = true`، `naiveReaderShiftSeconds = -12600`.

### D.6. تفاوت «لحظه» با «نمایش» — ریشهٔ اختلاف ۳:۳۰

اختلاف `13:00:02.534` در برابر `09:30:02.534Z` که در فاز ۷.۲۶ ثبت شده بود، **از خواننده** می‌آید نه از
داده: هر درایوری که ستون بدون timezone را «ساعت محلی» تفسیر کند (مثل `pg` در Node)، همان متن را
۳:۳۰ **زودتر** به UTC تبدیل می‌کند. آزمون ما این را عددی نشان می‌دهد: متن ستون و مقدار API در هر دو
timezone یکسان‌اند، در حالی که خوانندهٔ naive دقیقاً `offsetMinutes * 60` ثانیه اختلاف می‌سازد.

نتیجه: داده سالم است؛ تنها نمایش محلی (browser/Intl) است که ساعت را به وقت کاربر نشان می‌دهد و این
همان رفتار مورد انتظار است. **هیچ جمع/تفریق ثابت ۳:۳۰ در کد وجود ندارد** و اضافه هم نشد.

### D.7. دقت (precision)

- ستون‌ها `datetime_precision = 3` هستند و میلی‌ثانیه حفظ می‌شود: `21:30:42.123` → `.123`.
- `Message.createdAt`، `ConversationMember.lastReadAt` و `lastSeenAt` هر سه با الگوی `\.\d{3}$` بررسی
  و تأیید شدند (هم در نوشتن و هم در خواندن، در هر دو timezone).
- رشتهٔ API همیشه `.SSS` دارد و با `Z` تمام می‌شود (assertion صریح).

### D.8. آزمون E — ماندگاری بین process‌ها

نوشتن در یک process، بستن آن، و خواندن در process دیگر بخشی از طراحی آزمون است (فاز‌های `write` و
`read` جدا اجرا شدند و pidها در شواهد ثبت‌اند). مقدار و دقت در process تازه دقیقاً همان است؛ پس
`lastSeenAt` ماندگار است و به حافظهٔ process وابسته نیست.

### D.9. بررسی یکپارچگی دادهٔ موجود (فقط‌خواندنی)

روی DB توسعه (`core_db`) — بدون هیچ نوشتن:

```
rows_with_value = 10 ، future_rows = 0 ، future_beyond_one_hour = 0
```

اگر ردیفی به‌صورت ساعت محلی تهران نوشته شده و بعد UTC خوانده می‌شد، ۳:۳۰ در **آینده** ظاهر می‌شد. صفر
بودن این شمارنده یعنی دادهٔ موجود یکدست و instant است. هیچ backfill یا اصلاح داده انجام نشد.

### D.10. تصمیم نهایی (حالت ۱: فقط تفاوت نمایش)

| پرسش | پاسخ |
| --- | --- |
| تغییر schema؟ | **خیر** |
| مهاجرت جدید؟ | **خیر** |
| تغییر کد API/WS/UI؟ | **خیر** — قرارداد از قبل صریح است (ISO-Z) و مصرف‌کننده‌ها درست پارس می‌کنند |
| چه چیزی اضافه شد؟ | یک آزمون regression مستقل (`.tmp-p727/timestamp-contract.spec.ts`) + مستند‌سازی قرارداد |

دلیل: هیچ‌کدام از سه شرط «حالت ۳» (نگاشت اشتباه DB/Prisma) یا «حالت ۲» (ابهام قرارداد API) با شواهد
اثبات نشد؛ آنچه اثبات شد این است که **خوانندهٔ naive** متفاوت تفسیر می‌کند. تغییر نوع ستون این تفاوت را
حذف نمی‌کند و backfill روی دادهٔ درست، خطا ایجاد می‌کند.

---

## E. تست‌ها (فرمان واقعی، cwd، TZ، نتیجه)

| # | فرمان | cwd | TZ | exit | pass/fail/skip |
| --- | --- | --- | --- | --- | --- |
| 1 | `node .tmp-p727-run.cjs realtime-49f-baseline apps/api/.tmp-p727/jest-baseline.json --trust=deployment` | `E:\Ariya-Dev` | ارثی (Asia/Tehran) | 1 | 42 / 13 / 0 |
| 2 | `node .tmp-p727-run.cjs realtime-49f-fixed-deployment apps/api/.tmp-p727-jest-messaging.json --trust=deployment` | `E:\Ariya-Dev` | ارثی | 0 | 55 / 0 / 0 |
| 3 | همان با label `…-run2` | `E:\Ariya-Dev` | ارثی | 0 | 55 / 0 / 0 |
| 4 | `node .tmp-p727-run.cjs realtime-49f-fixed-legacy … --trust=legacy` | `E:\Ariya-Dev` | ارثی | 0 | 55 / 0 / 0 |
| 5 | `node .tmp-p727-run.cjs realtime-s12-isolation apps/api/.tmp-p726-jest.json --db=core_db_p726iso` | `E:\Ariya-Dev` | ارثی | 0 | 35 / 0 / 0 |
| 6 | `node --experimental-vm-modules node_modules/jest/bin/jest.js --runInBand src/messaging/messaging.gateway.spec.ts src/messaging/connection-registry.spec.ts` | `apps/api` | ارثی | 0 | 102 / 0 / 0 |
| 7 | `node --experimental-vm-modules node_modules/jest/bin/jest.js --runInBand src/auth/guards/jwt-auth.guard.spec.ts` | `apps/api` | ارثی | 0 | 5 / 0 / 0 |
| 8 | `node node_modules/jest/bin/jest.js src/lib/__tests__/messaging-socket.spec.ts` | `apps/web` | ارثی | 0 | 43 / 0 / 0 |
| 9 | `… ts-write-utc … 'TZ=UTC' 'P727_TS_PHASE=write' 'P727_TS_LABEL=utc'` | `E:\Ariya-Dev` | **UTC** | 0 | 1 / 0 / 0 |
| 10 | `… ts-read-utc … 'TZ=UTC' 'P727_TS_PHASE=read'` | `E:\Ariya-Dev` | **UTC** | 0 | 2 / 0 / 0 |
| 11 | `… ts-write-tehran … 'TZ=Asia/Tehran' 'P727_TS_PHASE=write'` | `E:\Ariya-Dev` | **Asia/Tehran** | 0 | 1 / 0 / 0 |
| 12 | `… ts-read-tehran … 'TZ=Asia/Tehran' 'P727_TS_PHASE=read'` | `E:\Ariya-Dev` | **Asia/Tehran** | 0 | 2 / 0 / 0 |

- **Baseline در برابر regression:** ردیف ۱ همان ۱۳ خطای فاز ۷.۲۶ را بازتولید کرد (۱۲ timeout + ۱ شکل
  presence) و ردیف‌های ۲ تا ۴ همان سوئیت را کامل سبز کردند.
- ردیف‌های ۶ تا ۸ `success=true` در JSON نتیجهٔ jest دارند.
- همهٔ اجرا‌ها روی DB یک‌بارمصرف بودند: `core_db_p727` (ساختهٔ `.tmp-p727-setup-db.cjs`) یا
  `core_db_p726iso` (که سوئیت S12 خودش اجازهٔ اجرا روی هر DB دیگری را نمی‌دهد).
- **هیچ تستی حذف یا skip نشد** و هیچ timeoutی بزرگ نشد (فاصلهٔ `waitFor` همان ۵ ثانیه باقی مانده است).

---

## F. امنیت و پایداری

| موضوع | وضعیت و شاهد |
| --- | --- |
| JWT و handshake | هر چهار حالت رد (بدون توکن، کلید ناشناخته، audience غلط، منقضی) در **هر دو** وضعیت 4401 می‌دهند؛ در deployment توکن‌های منفی با کلید RSA واقعیِ ناشناخته امضا می‌شوند تا علت رد، امضا باشد نه الگوریتم |
| tenant context | سوکتِ deployment از claim `tid` مقدار‌دهی می‌شود و تست‌ها با `tid` واقعی کاربر ساخته می‌شوند؛ S12 ۳۵/۳۵ صفر نشت نشان می‌دهد |
| membership | subscribe/send/read/typing همه از سرویس عبور می‌کنند؛ «subscribe غیر‌مجاز» و «presence برای غیر‌عضو → 404» در ۵۵ تست سبز است |
| boundary مستند‌شده | در وضعیت asymmetric، handshake **هیچ خواندنی از Core ندارد**؛ پس کاربر حذف‌شده یا `ver` بالاتر تا زمانی که deny-set آن را رد نکند متصل می‌ماند. این رفتار ADR-0006 §C است و اکنون در سوئیت pin شده، نه فرض |
| process | تنها یک listener روی 13001 (pid 14492، زنجیرهٔ pm2 → run-api-dev → nest --watch → cmd → node)؛ `/api/v1/health` = 200، `/api/v1/ready` = 200 (`"status":"ready"`، همهٔ DB checkها true)، `/.well-known/jwks.json` = 200 |
| restart watcher | نوشتن فایل زیر `apps/api/` باعث restart فرزند `nest --watch` شد (listener از pid 10112 به 14492)؛ watcher و والد pm2 تغییر نکردند. هیچ process‌ای به‌صورت دستی restart یا terminate نشد |
| cleanup harness | اجرای سبز ۴۹F فیکسچر خودش را پاک می‌کند (پس از run2: همهٔ شمارنده‌ها صفر). اجرای baseline که ۱۳ خطا داشت، ۲ tenant/۴ user باقی گذاشت — همان چیزی که ۷.۲۶ هم ثبت کرده بود — و با `.tmp-p727-iso-clean.cjs` پاک شد |

---

## G. Git و WIP

| مورد | مقدار |
| --- | --- |
| شاخه | `ui-redesign` |
| `HEAD` | `6ebdb4c` (بدون تغییر در طول فاز) |
| staged | ۰ |
| عملیات ممنوع | هیچ `commit` / `stage` / `push` / `stash` / `reset` / `checkout` / `clean` اجرا نشد |
| فایل tracked تغییرکرده توسط این فاز | `apps/api/test/messaging.e2e-spec.ts` (M)، `docs/reports/PHASE_49F_MESSAGING_CONTRACT.md` (M)، و همین گزارش (جدید/untracked) |
| کد محصول | **هیچ تغییری** در `apps/api/src/**` و `apps/web/src/**` |
| WIP قبلی | دست‌نخورده: ۲۷۹ فایل modified که از قبل وجود داشت (به‌همراه ۸۷۲ فایل untracked) همان‌طور که بودند ماندند — نمونه: `apps/api/test/hr.e2e-spec.ts` (mtime 2026-10-28) و `docs/reports/PROCUREMENT-FINAL-VALIDATION.md` (mtime 2026-10-25). مجموع modified در پایان ۲۸۱ است: همان ۲۷۹ + دو فایل این فاز |
| فایل‌های موقت این فاز | `.tmp-p727-*`، `apps/api/.tmp-p727*`، `.tmp-p727-evidence/` — همه untracked |

**آزمون baseline:** نسخهٔ اصلی سوئیت با `git show HEAD:apps/api/test/messaging.e2e-spec.ts` (خواندنی) در
مسیر موقت مادی شد؛ هیچ checkout یا بازگردانی فایل انجام نشد.

---

## H. موارد باز (وضعیت واقعی، بدون PASS فرضی)

1. **خطا‌های نوعِ از پیش موجود در سوئیت ۴۹F — OPEN (BLOCKED برای اجرای سخت‌گیرانه).**
   پنج خطای TS در فایل وجود دارد (`Prisma.UserCreateInput` / `Prisma.MessageAttachmentCreateInput` از
   کلاینت اشتباه، `keyof SocketPayloads` به‌جای `string`، و دو دسترسی `.body`/`.senderId` روی تایپ
   محدود). با config سخت‌گیرانهٔ repo، سوئیت **قبل از اجرای هر تستی** متوقف می‌شود (اجرا ثبت شد:
   0 tests). اجرا‌های این فاز با `diagnostics: { warnOnly: true }` انجام شد. پیشنهاد: در فاز بعدی تایپ‌ها
   با کلاینت درست Core اصلاح شود (تغییر رفتار نمی‌دهد، فقط اجرا‌پذیری).
2. **teardown سوئیت هنگام شکست انبوه — OPEN (کم‌اثر، مستند).** همان الگوی ۷.۲۶: اگر بسیاری از آزمون‌های
   سوکت timeout شوند، فیکسچر‌ها پاک نمی‌شوند. ابزار پاک‌سازی (`.tmp-p727-iso-clean.cjs`) موجود است.
3. **اجرا بدون لانچر — OPEN (ریسک عملیاتی).** سوئیت برای انتخاب وضعیت اعتماد به `P727_TRUST` و برای DB به
   `CORE_DATABASE_URL` وابسته است؛ اجرای مستقیم `npm run test:e2e` روی DB توسعه، دادهٔ shared را
   می‌نویسد. پیشنهاد: یک اسکریپت `test:e2e:messaging` که همین لانچر را با DB یک‌بارمصرف صدا بزند.
4. **مرز اعتماد asymmetric (کاربر حذف‌شده / `ver` بالاتر) — تصمیم محصول، نه نقص این فاز.** رفتار فعلی
   مستند و pin شده است؛ اگر سیاست مطلوب «بستن سوکت کاربر حذف‌شده» باشد، نیاز به یک خواندن Core در
   handshake یا یک رویداد revocation دارد — تغییر طراحی، خارج از دامنهٔ این فاز.
5. **گزارش فاز ۷.۲۶ باز‌نویسی نشد.** ردیف ۴۹F آن گزارش (۴۲/۵۵ و «در هر دو حالت توکن») و همچنین ابهام
   timezone، با شواهد این فاز **تصحیح** شده‌اند: عدد ۴۲/۵۵ درست بود، اما تفسیر آن نه — و «هر دو حالت»
   در واقع دو اجرای یکسان asymmetric بودند (بند‌های B.2-A3/A4).
6. **فیکسچر‌های مرحله B** (کد tenant: `p727-ts-utc`، `p727-ts-tehran`) عمداً در `core_db_p727` باقی
   ماندند تا مقادیر ثبت‌شده در شواهد قابل باز‌خوانی باشند؛ این DB یک‌بارمصرف است و با حذف آن، همهٔ
   فیکسچر‌ها هم می‌روند.

---

## پیوست — فهرست فایل‌های شواهد

```
.tmp-p727-evidence/realtime/
  phase-a-summary.json
  realtime-49f-baseline.meta.json / .results.json
  realtime-49f-fixed-deployment.meta.json / .results.json
  realtime-49f-fixed-deployment-run2.meta.json / .results.json
  realtime-49f-fixed-legacy.meta.json / .results.json
  realtime-s12-isolation.meta.json / .results.json
  realtime-diag-hmac.meta.json / .results.json

.tmp-p727-evidence/timestamp/
  phase-b-summary.json
  write-utc.json  read-utc.json  ws-utc.json
  write-tehran.json  read-tehran.json  ws-tehran.json
  ts-write-utc.meta.json  ts-read-utc.meta.json
  ts-write-tehran.meta.json  ts-read-tehran.meta.json
```