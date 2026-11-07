# Smart Inbox Deduplication & Attendance Terminology

Date: 2026-11-01 · Branch: `ui-redesign` · No DB/schema changes, no commits.

## A. Smart Inbox — notification source removed

**Decision:** the Smart Inbox aggregates *work and communication* only. Personal notifications live in the standalone Notification Center; showing them as an inbox source duplicated the same events twice.

**Removed from the inbox aggregation:**

- `NOTIFICATION` source registration + `NotificationService` dependency in `apps/api/src/home-inbox/core-inbox.sources.ts`
- `NotificationModule` import from `home-inbox.module.ts` (no remaining dependency there)
- `'NOTIFICATION'` member from `InboxSourceId` and `InboxCategory` (`platform/home-inbox/inbox-source.contract.ts`)
- `'NOTIFICATION'` values from `HomeInboxQueryDto` validators — requests for it now get a validation error instead of silently returning notification rows
- `NOTIFICATION` entries in `home-inbox-api.ts` types, `SOURCE_FALLBACK_HREF`, `SOURCE_ICONS`, and the «اعلان‌ها» filter pill in `KARTABLE_FILTERS`

Resulting filters: همه · تأیید‌ها و اقدامات · ارتباطات · درخواست‌های من — exactly the agreed structure. The ALL filter now cannot render notification rows, because the source no longer exists server-side.

**Preserved (verified untouched):** `NotificationService`, `NotificationModule` elsewhere, `CoreNotificationBell`, `/home/notifications` + `CoreNotificationsView`, unread counts, mark-as-read, publishers, DB model, global search `NOTIFICATION` indexing (`search-indexer/authorizer` untouched — its `NOTIFICATION` is a different enum), the communications-center decisions (announcements + reminders, no personal-notifications tab).

## B. Attendance terminology

| Old | New |
| --- | --- |
| پانچ دستگاه | دستگاه حضور و غیاب |
| دفتر پانچ روز‌های کاری | سوابق حضور و غیاب روزانه |
| هنوز پانچی ثبت نشده است | هنوز رکورد ترددی ثبت نشده است |
| پانچی با این فیلتر‌ها یافت نشد | رکوردی با این فیلتر‌ها یافت نشد |
| N پانچ | N رکورد تردد |
| فراموشی پانچ (fixtures) | فراموشی ثبت ورود یا خروج |

Changed: `ATTENDANCE_SOURCE_LABELS` (`lib/hr-api.ts`), `PERSONNEL_TRAFFIC_REPORT_SOURCE_LABELS` (API presentation — kept in sync, the drift guard spec still compares them), `HrAttendanceView` heading/scope/empty-state/total, `HrMyAttendanceView` guidance card, `HrDashboardView` module hint, and all affected specs.

**Unchanged:** `DEVICE`/`MANUAL` enums, schema, records, logic. "Fingerprint" was NOT adopted — the contract only guarantees a device source, not hardware type.

## Verification (real runs)

| Check | Result |
| --- | --- |
| Web `tsc --noEmit` | PASS |
| Web jest — CoreDashboard, hr-api, HrAttendance, HrTrafficReport, HrMyAttendance, PersonnelTraffic(view+detail) | **161/161 PASS** |
| API `tsc --noEmit` | PASS |
| API jest — report-export-presentation, report-export-labels (drift guard), hr-attendance-source | **32/32 PASS** |
| API jest — home-inbox.service.spec | Baseline failure: NestJS ESM (`Must use import to load ES Module: @nestjs/common`) — pre-existing tooling issue, unrelated to this diff; spec updated for new contract and compiles under tsc |
| eslint/prettier on touched files | clean |
| Live browser acceptance | Not performed — not claimed |

## Remaining

- A stale `source=NOTIFICATION` or `category=NOTIFICATION` request now returns a 400 (correct fail-closed behavior).
- `CoreHomeMetrics`' separate «اعلان‌های خوانده‌نشده» card still reads `/notifications/unread-count` independently — intentionally preserved, as it feeds the notification badge meaning, not the inbox total.
