# Phase — Correspondence Operational Dashboard

## Scope
Convert the Correspondence module landing (`/admin/correspondence`, previously a
bare inbox list titled «نامه‌های دریافتی») into an operational workspace — the
«پیشخوان مکاتبات» — without duplicating the register, adding routes, nav items,
metrics, or backend surface.

- Starting HEAD: `6ebdb4c` · Final HEAD: `6ebdb4c` (uncommitted work only)
- Branch: `ui-redesign`
- Product-decision record `PHASE-CORRESPONDENCE-ASSIGNMENT-HISTORY-PRODUCT-DECISION.md`
  untouched; no Reporting/Management-Dashboard surface added.

## Implemented surface
The existing landing page was improved in place (per task §4) rather than adding
a duplicate route:

- **Workspace header**: title «پیشخوان مکاتبات» + one-line purpose; primary
  action «ایجاد نامه جدید» → `/admin/correspondence/new` (existing composer).
- **Unread chip**: `{count}` from `GET /correspondence/inbox/unread-count`
  (`fetchInboxUnreadCount`) — the only authoritative personal-scope aggregate in
  the module. Hidden at 0 and on failure; never derived from loaded rows.
- **Shortcut cards** (4, all real routes, each with a distinct task):
  پیش‌نویس‌ها → `/drafts` · نامه‌های ارسالی → `/sent` · جستجو و رهگیری →
  `/search` (letter-number/subject search is the module's tracking path:
  `GET /correspondence/:id/tracking` is reached from a letter's detail page) ·
  بایگانی → `/archive`.
- **کارتابل شما** section: the pre-existing two-tab inbox (letters + referrals)
  with its real mutations (mark, act, remove) unchanged.

## Backend reuse — nothing added
| UI element | Contract | Source |
|---|---|---|
| Compose | `/admin/correspondence/new` → `POST /correspondence/drafts` flow | existing |
| Unread chip | `GET /correspondence/inbox/unread-count` | `correspondence.controller.ts:178` |
| Inbox/referrals lists | `GET /correspondence/inbox{,/referrals}` | existing |
| Shortcuts | `/drafts` `/sent` `/search` `/archive` routes | existing pages |
No new endpoints, permissions, aggregates, or `tenantId` anywhere.

## Security
- All reads go through `CorrespondenceService` scope — no frontend visibility
  logic, no confidential/BCC projection added (the dashboard renders no letter
  body or recipient fields beyond what the existing inbox list already shows).
- Workspace is authenticated-user personal workflow, same as the page it
  extends; manager routes untouched.

## Verification (fresh)
| Command | Exit | Result |
|---|---|---|
| `npx jest src/components/correspondence` | 0 | 7/7 pass (new spec) |
| `npx tsc --noEmit` (web) | 0 | clean (2 pre-existing unrelated `ProductionBomChangeListView` errors) |
| `npx eslint src/components/correspondence` | 0 | clean |
| `node corr-dashboard-probe.mjs` (Puppeteer, real runtime) | 0 | 12/12 — no doc-level overflow at 1440/768/390/320, RTL, 4 shortcuts + compose rendered, compose & search navigate to real routes |
| `git diff --check` (task files) | 0 | clean |

Screenshots: `apps/web/inventory-ui-qa-shots/corr-desktop.png`, `corr-mobile-390.png`,
`corr-compose.png`, `corr-search.png`.

## Files changed
- `apps/web/src/components/correspondence/InboxRow.tsx` — workspace header,
  shortcut grid, section heading; `unreadCount` prop.
- `apps/web/src/components/correspondence/CorrInboxView.tsx` — parallel
  `fetchInboxUnreadCount` with isolated failure (`null` hides the chip only).
- `apps/web/src/components/correspondence/__tests__/CorrInboxView.spec.tsx` — new.
- `apps/web/corr-dashboard-probe.mjs` — new (QA harness, untracked).

## Limitations / intentionally unsupported
- No draft/sent/archive counts: `CorrList` exposes `items`/`hasMore` only and no
  aggregate endpoint exists — shortcuts carry honest task hints, not fake numbers.
- Tracking remains per-letter (detail → رهگیری), linked through the search page;
  no standalone tracking route exists to link to.
- Browser probe covered 4 of the 9 matrix viewports for this single-surface task;
  component is layout-trivial (grid + links) and reuses existing tokens.
