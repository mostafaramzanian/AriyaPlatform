# Support Ticket Detail & Tracking Redesign

Date: 2026-11-02 · Branch: `ui-redesign` · File: `apps/web/src/components/core/CoreTicketDetailView.tsx`

## What changed (layout-only over the SAME real contract)

The page was restructured from a single-column stack into the wireframe's two-column
enterprise layout — every block is the server's own projection moved, not redrawn:

**Main column (2fr, primary):**
- Header card: subject, real tracking number (mono), status badge, meta line
  (type · priority · created), and a dedicated «شرح درخواست» section for the original body.
- «فایل‌های پیوست درخواست» — bound attachments via the authorized download route.
- «گفت‌وگو و پیگیری» — the chronological comment thread (internal notes keep their
  amber distinction; requesters/CC never receive them server-side).
- Reply composer (unchanged logic: pending-attachment claim, agent internal-note
  checkbox, comment cap, loading/error recovery) + closed-ticket notice.

**Sidebar (1fr, `aside`):**
- «اطلاعات و تاریخچه تیکت» — requester, مسئول پیگیری, نوع، اولویت، دسته‌بندی، تاریخ
  ثبت، آخرین به‌روزرسانی (`updatedAt`, new row), resolve/close times.
- «گیرندگان رونوشت» — real `ccRecipients` roster, read-only.
- «تغییر وضعیت» — rendered only when `canManage && availableTransitions`.
- Satisfaction form (RESOLVED/CLOSED + requester only) and read-only result.
- «تاریخچه وضعیت» — persisted `TicketStatusHistory` only.

**Responsive:** `lg:grid-cols-[minmax(0,2fr)_minmax(270px,1fr)]` → single column below lg.

## Deliberately not added

Departments/teams, SLA or response-time promises, reopen button (CLOSED is terminal),
fake recipient editing, markdown toolbar — none exist in the backend contract.

## Verified

| Check | Result |
|---|---|
| `CoreTicketDetailView.spec.tsx` | **25/25 PASS** |
| Web `tsc --noEmit` | PASS |
| prettier / eslint | clean |

**Not verified:** live browser screenshot across breakpoints (server-side rendering of
the grid is structural and responsive by class), agent-vs-requester two-view HTTP pass.
