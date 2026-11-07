# Universal Notification Engine — Implementation Report

| | |
| --- | --- |
| Date | 2026-11-01 (۱۴۰۵/۰۸/۱۱) |
| Scope | Centralized Windows desktop notification engine + ONE preference (items per popup, 1–5) |
| Status | Implemented, tested; closed-browser Web Push explicitly not implemented (see §9) |

---

## 1. Architecture

```
Module services (HR, Finance, Messaging, Commerce, Correspondence, Calendar,
Announcements, NotificationService)
        │  server-side recipient resolution (UNCHANGED — approvers, members,
        │  request owners, explicit audiences; actor excluded)
        ▼
ConnectionRegistry.publishToUsers  →  ONE WebSocket (/ws/messaging)
        ▼
RealtimeProvider (existing socket, existing replay-key dedupe)
        │  desktopItemFor(): personal events only; sender suppressed;
        │  shared invalidations (inventory/cms) never pop up
        ▼
DesktopNotificationBatcher (lib/desktop-notifications.ts)
        │  per-tab queue → batches of ≤ windowsNotificationBatchSize
        │  → localStorage cross-tab claim (one popup per browser)
        ▼
registration.showNotification (aria-sw.js)  /  new Notification (fallback)
        ▼
click → router.push(app-internal href) — backend re-authorizes destination
```

One engine, one preference, no per-module popups, no second WebSocket, no
second notification history — the Notification Center remains the record.

## 2. The single preference

- `UserPreference.windowsNotificationBatchSize Int @default(1)`
- Migration `20261102180000_user_preference_windows_batch` — additive only;
  existing rows get 1; `CHECK (BETWEEN 1 AND 5)`.
- DTO: `@IsOptional @IsInt @Min(1) @Max(5)` — PATCH semantics; no userId ever.
- Service: added to `PREFERENCE_SELECT`, `PreferenceDto`, `PREFERENCE_DEFAULTS`,
  `buildWriteData`. GET never writes (existing rule kept).
- Frontend: `preferences-api.ts` (type, patch, defaults, normalization),
  `PreferenceProvider.setWindowsNotificationBatchSize` (optimistic → persist →
  rollback), and an effect feeding `setDesktopBatchSize` into the engine on
  every settled value.
- Settings UI: new «اعلان‌های دسکتاپ ویندوز» card in the personal tab
  (ظاهر و دسترس‌پذیری), `OptionCards` radiogroup ۱–۵, plus a browser-permission
  status row and a gesture-bound «فعال‌سازی» button. No other notification
  controls were added — per the strict scope restriction.

## 3. Batching algorithm (verified by tests)

- Items sorted oldest-first by event `ts` inside each batch.
- `maxPerPopup = 1` → immediate delivery, no window.
- `maxPerPopup > 1` → `BATCH_WINDOW_MS = 1500` internal window; full batches
  flush instantly; window expiry drains the remainder (`flush(true)`).
- 5 items @2 → `2+2+1`; 8 items @3 → `3+3+2`; 12 items @5 → `5+5+2`.
- Dedupe by stable replay key (`event:row:transition`), 60s TTL — second
  transport of the same event never re-delivers.
- `setMaxPerPopup` applies to the next batch; a shrink flushes a full queue.
- Cross-tab: synchronous localStorage claim per batch fingerprint — N tabs
  produce one popup.
- Popup content: single item → clipped title/body + item href; batch →
  `آریا — N اعلان جدید` + numbered Persian-digest lines → `/home/notifications`.
- `tag` set so an identical re-rendered batch replaces itself.

## 4. Event coverage (existing paths reused)

| Event | Item | Href |
| --- | --- | --- |
| `notification.created` | payload title | /home/notifications |
| `announcement.published` | title | /home/announcements |
| `message.created` | «پیام جدید در پیام‌رسان» — sender suppressed client-side | /home/messages |
| `request.created` / `request.status_changed` | kind-labelled (مرخصی/مأموریت/مالی/…) | /home/inbox |
| `approval.pending` | «درخواستی در انتظار تأیید شماست» | /home/inbox |
| `reminder.created` | «یادآور جدید» | /home/calendar |

`inventory.changed`, `cms.changed`, `conversation.updated`, `typing.*`,
`presence.*` deliberately never pop up — no actionable personal recipient.

## 5. Files

- `apps/api/prisma/core/schema.prisma` + `migrations/20261102180000_user_preference_windows_batch/migration.sql`
- `apps/api/src/preferences/dto/preference.dto.ts`, `preference.service.ts`,
  `preference.service.spec.ts`, `dto/preference.dto.spec.ts` (new)
- `apps/web/src/lib/desktop-notifications.ts` (new), `lib/__tests__/desktop-notifications.spec.ts` (new)
- `apps/web/src/lib/preferences-api.ts`
- `apps/web/src/components/providers/PreferenceProvider.tsx`, `RealtimeProvider.tsx`
- `apps/web/src/components/core/CoreAppearanceSettings.tsx`
- `apps/web/public/aria-sw.js` (new — notificationclick only, no fetch cache)
- 6 spec fixtures updated for the new required field.

## 6. Verification results

| Check | Result |
| --- | --- |
| Prisma generate + `migrate deploy` (core_db) | applied, CHECK created |
| API jest `src/preferences` | **69/69** (incl. 11 new DTO + service cases) |
| Web jest `desktop-notifications.spec` | **15/15** (sizes, ordering, dedupe, claim, pref change, drain) |
| Web jest affected suites (preferences-api, AppearanceSettings, PreferenceProvider, SettingsCenter, SidebarPersonalization, CoreDashboard) | 48 + 83 pass |
| Web `tsc --noEmit` | clean |
| prettier | clean |
| `pm2 restart ariya-api` | online |

Tests caught two real bugs before delivery (remainder never flushed at window
expiry; localStorage bleed between tests) — both fixed.

## 7. Security

- Recipient resolution remains server-side; the client never picks recipients.
- Sender suppression for `message.created` is client-side only (frame already
  reaches members server-side); no authorization depends on it.
- Popup carries titles only — no letter bodies or chat text; `tag`/`data.href`
  are app-internal; click routes re-authorize normally.
- Delivery failure can never roll back a committed operation: the engine is a
  read-only consumer of an already-fanned event.

## 8. NOT implemented (honest scope)

- **Web Push / closed-browser delivery**: requires VAPID keys, a push
  subscription table, and a backend send path — none existed (no service worker
  or push infra was in the repo). Popups work while any Aria tab lives (focused
  or background); `aria-sw.js` is registered so `showNotification` and
  `notificationclick` survive focus changes, but it deliberately implements no
  `push` listener.
- Per-item click navigation inside a multi-item popup — native notifications
  support one click target; batches land on `/home/notifications`.
- Forcing Windows to show all 5 lines simultaneously — OS truncates; the center
  is the record.
- No E2E multi-user run executed — reported as not verified, not claimed.

## 9. Remaining limitations

- Batching is per browser installation (by design: delivery is a client concern;
  recipients/server are untouched). Two different devices each show their own
  popups — same as before.
- If the realtime socket is down, events arrive via the next resync's HTTP
  reads; no desktop popup is emitted for missed frames (in-app center still
  correct). Web Push would close this gap.
