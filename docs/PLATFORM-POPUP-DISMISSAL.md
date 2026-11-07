# PLATFORM RULE — POPUP DISMISSAL (Escape + empty-area click)

**Status:** APPLIED PLATFORM-WIDE (web)
**Owner rule:** «هر جا حالت پاپآپ (مودال / پنل / پنجرهٔ شناور) وجود دارد، کاربر باید بتواند آن
را با کلید `Esc` یا با کلیک روی فضای خالی بیرونِ خودِ پاپآپ ببندد.»
**One implementation:** `apps/web/src/hooks/use-dismissable-overlay.ts`

---

## 1. The rule

A popup surface is any layer that appears ON TOP of the page and is dismissible — a modal
dialog, a side drawer, a confirmation, a print preview, an anchored popover. Two paths,
and only these two, dismiss it:

1. **`Esc`** — bound on `document` (never on a wrapper element), so it works wherever focus
   happens to sit, including when nothing inside the popup is focused.
2. **A click on the EMPTY area** — the click's target must BE the backdrop layer itself. A
   click that lands anywhere inside the panel (a field, a button, a scroll area, the A4
   sheet) is never a dismissal, so a mis-click can never throw away what the user typed.

Both paths call the surface's **one** exit (`onDismiss` / `onClose` / `onCancel`). That is
where a caller's dirty guard lives (`CommerceSettingsGuard.requestGuard` asks «discard?»),
so the rule changes WHEN a popup can be left, never WHAT leaving means.

### Two invariants the hook enforces

- **`disabled` = a request in flight.** While `pending` / `isSaving` is true, neither path
  acts: a mutation that has been sent must be allowed to finish or fail on its own.
- **LIFO layers.** `layerStack` keeps registration order and only the TOPMOST open layer
  reacts to `Esc`. A discard confirmation raised over a settings drawer unwinds alone; the
  drawer, the chosen decision and the typed comment stay exactly where they were. One
  `Esc` closes one popup, always.

---

## 2. Why one hook (what had drifted)

Before this rule was centralised, twelve popups carried twelve hand-written stories:

| Surface | `Esc` | Empty-area click |
| --- | --- | --- |
| `CommerceSettingsDialog` (dialog + drawer) | yes | **no** |
| `CommerceConfirmDialog` | yes | **no** |
| `InventoryDialog` (inventory-shared) | yes | **no** |
| `ProductionBomItemDialog` | **no** | **no** |
| `HrEmployeesView` bulk-import dialog | **no** | **no** |
| `AuditModal` | **no** | **no** |
| `HrOrganizationChartStudio` inspector | **no** | **no** |
| `ComposerBody` signature canvas | **no** | yes |
| `CorrReferralDialog` | yes | yes |
| `CorrLetterList` delete confirm | yes | yes |
| `PrintLetterView` | yes | **no** |
| `CoreShell` mobile drawer | yes | yes |
| HR attendance / traffic day popover | **no** | **no** |
| `ComposerBody` schedule + 2 selects | **no** | yes |
| `CorrLetterList` row menu + date picker | **no** | yes |

Every `no` above is now a `yes` — through the hook for the modal/drawer/panel surfaces, and
through the same pair of paths for the anchored popovers that already owned their
outside-click effect.

---

## 3. Where the rule is applied

### Modal shells (Escape via the hook, backdrop via `backdropProps`)

- `components/commerce/settings/CommerceSettingsDialog.tsx` — **the screenshot case**: «گروه
  بازرگانی جدید» and every other Commerce create/edit form.
- `components/commerce/CommerceConfirmDialog.tsx`
- `components/inventory/inventory-shared.tsx` (`InventoryDialog`)
- `components/production/ProductionBomItemDialog.tsx`
- `components/hr/HrEmployeesView.tsx` (`BulkImportDialog`)
- `components/sections/AuditModal.tsx`
- `components/correspondence/CorrReferralDialog.tsx`
- `components/correspondence/CorrLetterList.tsx` (`CorrDeleteDialog`)
- `components/correspondence/PrintLetterView.tsx` — the grey area around the A4 sheet.
- `components/correspondence/ComposerBody.tsx` — the signature drawing canvas.

### Popup-shaped panels that are not `fixed inset-0`

- `components/commerce/purchase/CommerceCommercialDecisionPanel.tsx`
- `components/commerce/purchase/CommerceWorkflowStepDecisionPanel.tsx`
- `components/hr/HrOrganizationChartStudio.tsx` — the unit inspector beside the canvas.

Both Commerce decision panels used to stop propagation from their own React `onKeyDown`, so
the confirmation they raise closed BOTH surfaces on one `Esc`. They are layers now, which is
what makes the confirmation unwind alone.

### Anchored popovers (outside-click effect + the hook's Escape half)

- `components/hr/HrAttendanceView.tsx` and `components/hr/HrTrafficReportView.tsx` — the
  Jalali day popover (previously had NEITHER path).
- `components/correspondence/ComposerBody.tsx` — schedule field, category select, custom select.
- `components/correspondence/CorrLetterList.tsx` — row menu and the two date pickers.

Pre-existing popovers that already implemented both paths keep their own inline effects:
`CoreDateChip`, `CoreHeader` user menu, `CoreGlobalSearch`, `CoreNotificationBell`,
`CoreSelect`, `ui/jalali-date-input`, `RecipientPicker`, `HrEmployeesView` column settings.
They are the same rule; they are not a second implementation of the modal half.

---

## 4. Checklist for a NEW popup

- [ ] Modal / drawer / full-screen overlay → call `useDismissableOverlay({ open, disabled,
      onDismiss })` and spread `backdropProps` on the LAYER (not on the panel).
- [ ] Anchored popover → call the hook for `Esc`, and keep the document `mousedown` effect
      that ignores clicks inside your own container.
- [ ] Mounted-only-while-open components pass `open: true` (the layer exists for their whole
      lifetime); conditionally-rendered ones pass their real flag.
- [ ] Pass `disabled` whenever a mutation is in flight.
- [ ] `onDismiss` must be the same exit your «انصراف» button uses.
- [ ] Do NOT add a React `onKeyDown` for `Esc` on a surface that is a layer — the document
      listener already owns it, and a second handler is what breaks the LIFO rule.

---

## 5. How the rule is verified

**jsdom (the permanent guard, `jest`)** — one spec for the mechanism plus one behaviour test
per surface:

- `src/hooks/__tests__/use-dismissable-overlay.spec.tsx` — Escape, the empty-area click, the
  click-inside refusals, the `disabled` gate, and the LIFO stack (one Escape, one popup).
- `commerce/__tests__/CommerceCommercialSettings.spec.tsx` — «گروه بازرگانی جدید».
- `commerce/__tests__/CommerceCommercialDecision.spec.tsx` — the confirmation unwinds alone
  over the panel; nothing dismisses while the decision is in flight.
- `hr/__tests__/HrEmployeesView.spec.tsx`, `hr/__tests__/HrAttendanceView.spec.tsx`,
  `inventory/__tests__/InventoryStockView.spec.tsx`,
  `production/__tests__/ProductionBomItemDialog.spec.tsx`,
  `sections/__tests__/AuditModal.spec.tsx`.

`fireEvent.click(backdropElement)` is how a test clicks the EMPTY area: it dispatches ON the
backdrop, exactly the target a real click on the grey area produces — `user.click` always
clicks a point, which in jsdom is the panel's centre.

**Live browser (real Chrome, real stack — web :13000 / API :13001)** — 14/14 checks passed
driving the real UI: login, then for «گروه بازرگانی جدید» (`/admin/settings?tab=commerce&view=commercial`),
«بار‌گذاری گروهی پرسنل», the inventory «ثبت رسید» dialog and the HR Jalali day popover:
opens → Escape closes; opens → a real click on the empty area closes; opens → a real click
inside the panel does NOT close.