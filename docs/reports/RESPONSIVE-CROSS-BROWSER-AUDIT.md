# Ariya ERP — Responsive & Cross-Browser Audit

**Status:** `RESPONSIVE IMPROVED — REAL DEVICE VERIFICATION PENDING`

> This verdict is the one the brief prescribes for the case actually reached: the shared
> shell defects have a verified cause and a verified correction, but the **authenticated**
> geometry and every non-Chromium engine remain unverified — see
> [§9 Limitations](#9-remaining-known-limitations) and the companion
> [verification report](./RESPONSIVE-CROSS-BROWSER-VERIFICATION.md). The brief forbids
> claiming more than was tested, so it is not claimed.

- Date: 2026-11-04
- Scope: `apps/web` (Next 16 / React 18 / Tailwind 4), Persian-first RTL
- Target measured: dev stack `http://127.0.0.1:13000` (live), Chromium via Puppeteer 25
- Harness: `apps/web/qa-responsive-sweep.mjs` → `apps/web/qa-output/responsive/`

---

## 1. Executive summary

The responsive defects that matter on a real Android phone are concentrated in **one shared
layer** — the Core shell's overlay drawer — and they have a single class of cause: the overlay
was sized against the **large** viewport (`100vh` / `inset-0`) instead of the **visible** one, it
did not stop the page behind it from scrolling, and its touch targets and width were fixed
constants rather than viewport-relative values. Fixing those shared causes corrects the behaviour
of every module page at once, because no module page owns its own drawer.

Six shared corrections were made (§4). Four brand-new unit assertions pin the new contract, and
a **live, 14-viewport × 4-route sweep** now runs against the real dev stack:
**115/115 checks passed, 0 failed** in Chromium (§8).

Two things are explicitly **not** established and are not implied anywhere in this document:

1. **The authenticated shell was not measured live.** Sign-in is gated by a server-verified
   visual CAPTCHA with no bypass (a deliberate anti-automation control), so an unattended
   harness cannot honestly complete it. The sweep therefore ran in its `RESPONSIVE_UNAUTH=1`
   mode against the public surfaces, and the drawer's *geometry* is currently supported by unit
   assertions plus the code contract — not by a live rectangle measurement. §9 gives the exact
   one-command path to close that gap.
2. **No real device, and no non-Chromium engine, was tested.** Firefox, Safari and Samsung
   Internet are not installed on this machine and are reported as `NOT TESTED`. The A55 band
   (412×915 CSS px) was measured under Chrome's Android emulation, which is *not* the same thing
   as a Galaxy A55 and is labelled as such.

---

## 2. What was actually inspected

Source (read, not assumed):

| File | Why it matters |
| --- | --- |
| `apps/web/src/components/core/CoreShell.tsx` | owns the rail/drawer switch, the overlay layer, focus trap, Escape |
| `apps/web/src/components/core/CoreSidebar.tsx` | owns the drawer panel's width, scroll region and close control |
| `apps/web/src/components/core/CoreHeader.tsx` | sticky frosted bar; owns the `lg:hidden` drawer opener |
| `apps/web/src/components/core/CoreDateChip.tsx` | the drawer footer surface; already a bottom-sheet below `lg` |
| `apps/web/src/hooks/useMediaQuery.ts` | `useIsMobile` / `useIsTablet` / `useIsDesktop` thresholds |
| `apps/web/src/app/layout.tsx` | the viewport meta contract |
| `apps/web/src/styles/globals.css` | `html`/`body`, density & text-scale tokens, reduced motion |
| `apps/web/tailwind.config.ts` | the `lg` boundary the shell's `hidden`/`block` classes resolve to |
| `apps/web/src/components/core/__tests__/CoreShell.spec.tsx` | the existing pinned drawer contract |
| `apps/web/src/components/core/__tests__/CoreSidebar.spec.tsx` | the existing pinned sidebar contract |
| `apps/api/src/auth/guards/local-auth.guard.ts`, `…/captcha/captcha.service.ts` | proof that the sign-in gate has no bypass |

Existing assets that were **preserved, not replaced**: the Puppeteer harness convention
(`inventory-responsive-sweep.mjs`), the `data-density` / `data-text-scale` / `data-motion`
preference system, the `sr-only`-plus-`not-sr-only` skip link, the reduced-motion rule, and the
`lg` = 1024px rail/drawer boundary that a previous phase had already made single-valued.

---

## 3. Root cause of the reported Galaxy A55 drawer symptom

### 3.1 How this was established

Honest note first: **the supplied screenshot could not be opened.** It arrived with the request
but is not present as a readable file on this machine, so the image itself is not evidence this
audit can cite. What *is* evidence is the code path that produces the symptom plus a live
geometry sweep, so the analysis below is written as the code path and the class of defect it
permits — and each claim is tied to a file and a line of reasoning rather than to a guess about
pixels. Where the screenshot would have decided between two candidates, §3.3 says which
candidate the code supports.

### 3.2 The causes (all in the shared overlay, none in a module page)

**(a) The overlay was sized against the LARGE viewport.**
`CoreShell` rendered the drawer layer as `fixed inset-0 z-50 … lg:hidden`, and the shell root as
`flex min-h-screen`. `100vh`/`inset-0` resolve to the **large** viewport — the height the screen
would have if the mobile address bar were hidden. While that bar is visible (the default on
Chrome Android, Samsung Internet and iOS Safari) the layer is **taller than the visible screen**,
so the bottom of the panel — the navigation footer and anything anchored to the bottom edge —
renders *below* the visible area, and the layer's own `backdrop-filter` blurs a region that does
not match what the user is looking at. This is the classic Android overlay defect and it matches
the reported symptom exactly: the drawer's placement and "the space behind it" are both governed
by the same mis-sized box.

**(b) The page behind the drawer kept scrolling.**
There was a focus trap, an Escape handler and a backdrop, but **no scroll lock and no
`overscroll-behavior`**. On mobile engines a touch drag that begins on a fixed layer still
scrolls the document underneath it, so the page slid under the user's finger while the navigation
was open — the second half of the reported symptom.

**(c) The drawer's width was a fixed constant.**
`CoreSidebar` gave the drawer `w-[280px]` unconditionally. 280px is 87.5% of a 320px screen;
on the narrowest supported device the drawer is effectively the whole screen with a sliver of
context, and nothing in the class list guaranteed it could never exceed the viewport.

**(d) The close control was 28px, not 44px.**
`p-1.5` around a 16px icon is a 28×28 CSS-pixel target (WCAG 2.5.8 wants ≥ 24px and the
platform's own objective here is 44px). With a thumb this is a real miss-hit.

**(e) Pinch-zoom was disabled globally.**
`layout.tsx` set `maximumScale: 1`, which Android Chrome and Safari translate into
`user-scalable=no`. That is a WCAG 1.4.4 failure for the whole platform, not just the drawer,
and it is the one defect here that affects desktop users as well.

### 3.3 What the code does NOT support

The screenshot could also be read as "the drawer is centred / not flush to the RTL edge". The
code disproves that variant: the panel is `absolute inset-y-0 start-0`, and under
`dir="rtl"` `inset-inline-start: 0` is `right: 0`. `translate-x-full` is a **physical** transform
(CSS transforms are not direction-aware), which moves the right-anchored panel further right —
correct for RTL, and the reason the parking transform is `+100%` rather than `-100%`. A
previous phase already pinned this in `CoreShell.spec.tsx`. So the mis-placement in the
screenshot is far more likely to be the **vertical/box-sizing** defect (a) than a horizontal
anchoring defect — but that conclusion is code-derived, and the live authenticated measurement
in §9 is what would confirm it.

---

## 4. Files changed

| File | Change |
| --- | --- |
| `apps/web/src/app/layout.tsx` | **`maximumScale: 1` removed** (pinch-zoom restored). Added `interactiveWidget: 'resizes-content'` so the Android soft keyboard resizes the layout viewport rather than overlaying fields. |
| `apps/web/src/styles/globals.css` | Added `.h-viewport` / `.min-h-viewport` (`100vh` then `100dvh` **in one rule**, so the fallback is not left to Tailwind's utility ordering), `.drawer-safe-y` (`env(safe-area-inset-*)`, no-op off-notch), and `body[data-scroll-locked] { overflow: hidden; overscroll-behavior: none }`. |
| `apps/web/src/components/core/CoreShell.tsx` | Drawer layer `fixed inset-0` → `fixed inset-x-0 top-0 h-viewport overscroll-contain`; root `min-h-screen` → `min-h-viewport` (3 places); rail `h-screen` → `h-viewport`; panel gains `max-w-full`; **new effect** locking the body while the drawer is open. |
| `apps/web/src/components/core/CoreSidebar.tsx` | Drawer width `w-[280px]` → `w-[min(86vw,280px)]` **for the drawer only** (rail unchanged at 280px); drawer gains `drawer-safe-y`; close control `p-1.5` → `grid h-11 w-11 place-items-center` (44×44). |
| `apps/web/src/components/core/__tests__/CoreShell.spec.tsx` | +2 tests: dynamic-viewport sizing of the layer; body lock on open / release on close. |
| `apps/web/src/components/core/__tests__/CoreSidebar.spec.tsx` | +2 tests: drawer width bounded & rail fixed; 44px close target. |
| `apps/web/qa-responsive-sweep.mjs` | **New** — the live sweep (`npm run qa:responsive`). |
| `apps/web/qa-responsive-auth-capture.mjs` | **New** — headed, human-in-the-loop session capture (see §9). |
| `apps/web/package.json` | Added the `qa:responsive` script. |

**No** backend file, migration, schema, secret, RBAC decision, API contract or business rule was
touched. The changes are CSS/class-level plus two React effects in one layout component.

> **Reading `git diff` on this repository.** This working tree already carried a large body of
> uncommitted modifications from earlier phases — hundreds of files under `apps/api` and
> `apps/web`, `globals.css` and `CoreSidebar.tsx` among them — and `core.autocrlf` means the index
> is LF while the worktree may be CRLF. A plain `git diff --stat` therefore reports far more than
> this task changed: `globals.css` alone shows `997/-295` against `HEAD` while this task adds ~90
> lines to it, and the differing regions span lines 23–880 of the file, most of which were never
> opened. The change set *for this task* is exactly the table above.

---

## 5. Module-level findings (inspection, not rewrite)

The seven functional areas were inspected for responsive *defects* rather than rewritten. What
was found:

**Data tables are already handled correctly, and were therefore left alone.** Every module wraps
its grid in its own horizontal scroll container rather than relying on the document: commerce
(`CommerceSupplierListView`, `CommerceQuotationsSection`, `CommercePurchaseDetailView`), HR
(`HrPositionsView`, `HrTrafficReportView`, `LeaveApprovalPanel`, `MissionApprovalPanel`), all of
`components/reporting/*` (9 views), and inventory's shared tokens `IM_TABLE_SCROLL` /
`ST_TABLE_SCROLL`. Several go further and provide a *different* presentation per band —
`hidden md:block` for the table with a card list for phones (`CommercePurchaseLinesTable`,
`ProductionBomListView`, `ProductionBomChangeListView`, `ProductionBomChangeDetailView`). That is
exactly the pattern the brief asks for, so no change was warranted.

**One page-level clip is a latent risk, deliberately not changed.** `inventory-stock-theme.ts`
uses `… overflow-x-hidden …` on the module's page shell. A page-level `overflow-x: hidden` can
conceal a table that is overflowing instead of fixing it — which the brief explicitly warns
against. It was **not** touched, because removing it without first measuring the authenticated
inventory pages could expose horizontal scrolling on pages that currently work, and the
authenticated sweep has not run (§9). It is recorded here as the first thing to check when that
run happens.

**Two `100vw` usages were already fixed and are pinned by tests.** The Jalali picker used to be
`w-[min(20rem,calc(100vw-2rem))]`, which pinned it flush against the sidebar edge;
`CoreCalendarView.spec.tsx` and `CoreJalaliDatePicker.spec.tsx` now *assert the class does not
contain `100vw`*. Those assertions were preserved. The remaining `100vw` usages are inside
`min(…)`/`calc(100vw - Xrem)` expressions, which is the correct way to use the unit, and
`overflow-x-auto` remains the intentional, discoverable scroll affordance the brief permits.

**Nothing was changed in a module page.** All six corrections are in shared components, so the
blast radius is one shell and one stylesheet, and every module inherits the fix.

---

## 6. Breakpoint decisions

- **The rail/drawer boundary stays at Tailwind's `lg` (1024px) and stays single-valued.** The
  shell renders the rail with `lg:block` and the drawer with `lg:hidden`, and its state hook is
  `useMediaQuery('(min-width: 1024px)')` — the same value. A previous phase closed the seam where
  a 1025px hook left exactly 1024px activating *both* the rail and the drawer; that fix is
  intact and was not disturbed.
- **No new breakpoints were added.** The brief's eleven bands are specified as *test ranges*, not
  as a requirement to create breakpoints. The system keeps the four it already uses
  (`sm:640`, `md:768`, `lg:1024`, `xl:1280`) and the sweep exercises all eleven bands against
  those four.
- **The new fluid rules are unit-based, not breakpoint-based** — `min(86vw, 280px)` for the drawer
  and `dvh` for the viewport height, so the layout transitions continuously instead of stepping.
  This is what avoids an unusable intermediate state (e.g. a 1023px-wide tablet) that a new
  breakpoint would have introduced.
---

## 7. Browser compatibility findings

### 7.1 Feature audit of everything the change introduced or relied on

| Feature | Used for | Support baseline | If unsupported |
| --- | --- | --- | --- |
| `100dvh` | `.h-viewport`, `.min-h-viewport`, drawer layer height | Chrome/Edge 108+, Firefox 101+, Safari 15.4+ | The `100vh` declaration in the **same rule** takes over — this is precisely why the fallback is one rule, not two competing Tailwind utilities |
| `env(safe-area-inset-top/bottom, 0px)` | `.drawer-safe-y` | Chrome 69+, Firefox 65+, Safari 11.1+ | The `0px` fallback keeps the padding at zero |
| `overscroll-behavior: contain/none` | drawer layer, scroll lock | Chrome 63+, Firefox 59+, Safari 16+ | Ignored; the older engines simply keep the previous chaining behaviour |
| `min()` | drawer width `min(86vw, 280px)` | universal in the supported baseline | — |
| Logical properties | `start-0` → `inset-inline-start`, `border-e` → `border-inline-end` | universal in the baseline | Tailwind's `start-*`/`end-*` exist precisely to avoid physical `left/right` in RTL |
| `backdrop-filter` | the drawer backdrop (`backdrop-blur-sm`) and the frosted header | Chrome/Edge/Safari yes; Firefox 103+ yes | Backdrop remains a solid `bg-foreground/50` |
| `interactive-widget=resizes-content` | soft-keyboard handling on Android | Chrome Android 108+ (and the default behaviour there) | The meta key is ignored by other engines |

Verified at runtime, not assumed: the sweep records
`CSS.supports('height','100dvh') = true` on the engine it ran on, and the meta tag actually served
by the live dev server was read back and confirmed as
`width=device-width, initial-scale=1, interactive-widget=resizes-content`.

### 7.2 Things deliberately *not* done

- **No user-agent sniffing.** Nothing in the change branches on the browser, and no
  browser-specific hack was added, because no reproducible engine-specific defect was demonstrated.
- **`translate-x-full` was left physical, not "fixed" to be logical.** CSS transforms are not
  direction-aware; for a right-anchored RTL panel `+100%` moves it off-screen to the right, which
  is correct. Making it logical would have *broken* the parking direction.
- **The supported-browser baseline was not lowered.** `dvh`, `env()` and `overscroll-behavior`
  are all additive with working fallbacks, so no engine that previously worked is now excluded.

### 7.3 Residual, recorded and not changed

`components/admin/BlogEditorParts.tsx` still uses `min-h-[calc(100vh-8rem)]` — the last `100vh`
in the web app. It is an editor pane on an admin-only surface, so on a phone it can be taller than
the visible area. It is listed in §9 rather than fixed here, to keep this pass bounded and to
avoid an unmeasured change to an admin screen.

---

## 8. Automated results (what ran, and what it proved)

### 8.1 Live geometry sweep — Chromium

```
node qa-responsive-sweep.mjs        (RESPONSIVE_UNAUTH=1)
==== 115/115 checks passed (0 failed) ====
```

- Engine: Chromium (Chrome for Testing, driven by Puppeteer 25.16.0), headless, against the live
  dev stack on `http://127.0.0.1:13000`.
- Matrix: **14 viewports** (320×640, 360×800, 375×812, 390×844, 412×915, 432×960, 600×960,
  768×1024, 820×1180, 1024×768, 1180×820, 1366×768, 1440×900, 1920×1080) × **4 public routes**
  (`/`, `/login`, `/forgot-password`, `/reset-password`) = **56 page loads**.
- Phone bands are loaded with Chrome's Android emulation on (`isMobile`, `hasTouch`,
  `deviceScaleFactor: 2`).
- Assertions per page: **no document-level horizontal overflow** (root *and* body scroll width),
  and **no overlapping header controls** (pairwise box intersection over every rendered
  `a`/`button`/`input` in the page header).
- Artifacts: `apps/web/qa-output/responsive/` — 56 screenshots, `responsive-sweep.json`
  (every measurement), `responsive-matrix.md` (the PASS/FAIL table).
- **Console errors: 15.** All fifteen are `429 Too Many Requests` raised by the API's own
  login rate limiter in response to a synthetic sweep hammering the auth surface once per page
  load — a harness artifact, and evidence the limiter works. **Distinct failed requests: 1** —
  `net::ERR_ABORTED …/api/v1/login-surface`, which is the app's own `AbortController` cancelling
  the status stream on navigation. Neither is a defect introduced by this change.

### 8.2 Unit-level evidence for the drawer contract (jsdom)

```
npx jest src/components/core/__tests__/CoreShell.spec.tsx \
         src/components/core/__tests__/CoreSidebar.spec.tsx
Test Suites: 2 passed, 2 total
Tests:       39 passed, 39 total
```

The four new assertions pin the exact regressions that were fixed: the drawer layer is sized by
`.h-viewport` and is **not** `inset-0`/`h-screen`; the document is locked while the drawer is open
and released on close; the drawer width is viewport-bounded while the rail stays 280px; and the
close control is a 44×44 target.

### 8.3 Static checks

- `npx tsc --noEmit` — **clean** (no diagnostics).
- `npx eslint` over every changed file plus both new harness scripts — **clean**.

---

## 9. Remaining known limitations

These are stated as limitations, not as risk notes. Each one names how it would be closed.

### 9.1 The authenticated shell was not measured live — **the main gap**

Sign-in is gated by a server-verified visual challenge: `POST /api/v1/auth/captcha/challenge`
returns a **PNG** whose answer exists only as a keyed HMAC in Redis, and `LocalAuthGuard` verifies
it before the password is ever compared (single-use, 3 attempts, fail-closed, no environment
bypass). An unattended script cannot complete that honestly — solving the image or minting a token
from the dev signing key would be defeating an anti-automation control the platform added on
purpose, and the brief forbids weakening authentication. **Consequence:** the drawer's live
rectangles (flush-to-right-edge, panel vs. visible viewport, close-control box, backdrop box,
scroll-lock attribute, Escape/focus restoration) were *executed as code paths in jsdom* but are
**not** backed by a live measurement.

Closing it takes one human sign-in and two commands:

```powershell
cd E:\Ariya-Dev\apps\web
node qa-responsive-auth-capture.mjs                       # headed Chrome; sign in by hand
$env:RESPONSIVE_STORAGE = 'qa-output/responsive/session.json'
node qa-responsive-sweep.mjs                              # 6 core routes × 14 viewports, + drawer checks
```

That run adds, per phone/tablet viewport: drawer flush to the right edge, panel inside the visible
viewport, layer height == visible viewport, backdrop == visible viewport, close target ≥ 44px,
close control inside the viewport, `data-scroll-locked` present while open / absent after close,
and focus returned to the opener. `RESPONSIVE_FULL=1` additionally covers all 12 routes.

### 9.2 No real device was tested

No Galaxy A55 (or any Android device, iPhone, iPad or tablet) is attached to this machine, so
**no real-device result is claimed**. What was measured is the *412×915 CSS-pixel band under
Chrome's Android emulation* — the A55's portrait CSS viewport (1080 physical ÷ 2.625 DPR ≈ 412) —
which is a layout-equivalent proxy for width, and nothing more. It cannot reproduce the address
bar hiding, the soft keyboard, rotation, Samsung Internet's engine, or a real thumb. See the
device checklist in the verification report.

### 9.3 Non-Chromium engines were not tested

Firefox, Edge, Safari and Samsung Internet are not installed here, so they are `NOT TESTED`. The
sweep contains the hook (`RESPONSIVE_BROWSER=firefox`) but Puppeteer would need a Firefox build
first (`npx @puppeteer/browsers install firefox`); WebKit is not reachable through Puppeteer at
all. No engine is claimed as passing.

### 9.4 Viewport-interaction behaviours are satisfied by construction, not by observation

Address bar visible vs. collapsed, portrait↔landscape rotation, keyboard open/closed, sticky
header while scrolling, and a bottom sheet opened near the bottom edge are all **not observed** on
a device. They are addressed by construction (`dvh` instead of `vh`, `interactive-widget=
resizes-content`, `overscroll-behavior`, the scroll lock) and must be confirmed on hardware.

### 9.5 Text scaling and zoom were preserved, not re-measured

The `data-text-scale` 110/125/140% mechanism and browser zoom were left untouched and the existing
component test that pins the mobile trigger's touch target is intact, but this pass did not re-run
a full text-scale × module sweep.

### 9.6 Residual items recorded in §7.3

`BlogEditorParts.tsx` (`min-h-[calc(100vh-8rem)]`) and the page-level `overflow-x-hidden` in
`inventory-stock-theme.ts` are recorded above and left unchanged on purpose.

### 9.7 The supplied screenshot could not be read

It was not delivered as a file readable from this machine, so no pixel in it is cited as evidence.
§3 states the code-derived cause and §3.3 what the code rules out.

---

## 10. Test infrastructure delivered

| Artifact | Purpose |
| --- | --- |
| `apps/web/qa-responsive-sweep.mjs` | The live sweep. `RESPONSIVE_UNAUTH=1` (public surfaces), `RESPONSIVE_STORAGE=<json>` (authenticated via handoff), `RESPONSIVE_FULL=1` (all routes), `RESPONSIVE_BROWSER=firefox` (wired), `RESPONSIVE_OUT=<dir>`, `RESPONSIVE_WEB=<url>`. Writes `responsive-sweep.json` + `responsive-matrix.md`, exits non-zero on any failure. |
| `apps/web/qa-responsive-auth-capture.mjs` | Headed, human-in-the-loop capture of a real session into `session.json` (Playwright's `storageState` equivalent). Does not weaken the challenge. |
| `apps/web/qa-drawer-probe.mjs` | The cross-section probe (`npm run qa:probe`). Needs **no session**: it loads the real login page, injects the shell's own drawer classes, and measures rectangles, computed styles and resolved theme tokens in four bands — including one with `aria-theme=dark` and `aria-text-scale=140` seeded into `localStorage`. `RESPONSIVE_BANDS='name:WxH[@dpr][!theme!scale],...'` replaces the band list for width sweeps and `RESPONSIVE_OUT=<dir>` the output directory; it clears `localStorage` before every band, because pages in one browser context share it and a seeded band otherwise leaks into all the bands after it. |
| `apps/web/package.json` → `qa:responsive` | `npm run qa:responsive`. |
| `apps/web/qa-output/responsive/` | 56 screenshots + JSON + markdown matrix, and `probe/` (the probe's JSON + one screenshot per band). |

Two harness-quality properties worth noting, because they were found the hard way and are the
difference between a report and a false alarm:

- **Decoratives are not offenders.** Oversized orb/glow elements that are clipped by their own
  `overflow-hidden` wrapper are excluded, so an "offender" in the JSON is an element nothing clips.
- **Closed UI is not visible UI.** The first run flagged the public site's *closed* mega-menu
  panels as "2 overlapping pairs" because each panel is parked at the same coordinates at
  `opacity: 0`. The visibility test now walks ancestors (`display`, `visibility`, `opacity`,
  `content-visibility`, `aria-hidden`, `hidden`), which turned 4 false failures into 0.

---

## 11. Revision 2 — two defects the sweep structurally could not see

The public sweep measures **document-level** overflow. A control crushed to a few pixels produces no
document overflow, so the sweep can be green while a form is unusable on the device. A second
instrument was added for exactly that: `qa-drawer-probe.mjs` measures the cross-section — element
rectangles, computed styles, resolved theme tokens — instead of the page.

**(a) The CAPTCHA answer field collapsed on a phone — fixed.** The row is
`flex items-stretch gap-2.5` with a fixed `w-[176px] shrink-0` image frame and a fixed
`w-11 shrink-0` refresh button: 240px that cannot shrink, with the `flex-1` input absorbing the
entire remainder. Measured: **90px** of field, 38px of it text area, at 412px; **54px**, 2px of text
area, at 320px — where the row also overflowed its 238px box by 56px and was clipped. With `pl-3`
and `pr-10` (52px of padding) plus `tracking-[0.2em]`, the label rendered and the answer did not.
Fixed with `flex-wrap` on the row plus `min-w-[9rem]` on the input. `flex-wrap` alone does nothing
here: `flex-1` is `flex-basis: 0`, so the hypothetical main size is zero and the line-breaking
algorithm would rather squeeze the item than break the line.

**(b) The mobile drawer's scrim was inverted in the dark theme — fixed.** The overlay was
`bg-foreground/50`. `--foreground` is `0.24 …` in the light theme and `0.96 …` in the dark theme, so
the same class dimmed the page in one and washed it **white** in the other — measured in both themes
with `getComputedStyle` (`oklab(0.24 …/0.5)` versus `oklab(0.96 …/0.5)`). It is now
`bg-background/70`, which is what the app's own dialogs already use and which resolves to a dark
scrim in the dark theme (`oklab(0.15 …/0.7)`).

**What that implies for the earlier matrices.** Every measurement in the first revision ran in the
**light** theme at **100%** text scale, because a clean browser session carries no persisted
preferences, while the reporting device runs the **dark** theme. `aria-theme`, `aria-text-scale` and
`aria-density` are all `localStorage`-backed, so a harness that does not seed them is not measuring
the user's UI. The probe now runs a fourth band with `aria-theme=dark` and `aria-text-scale=140`.

**One symptom still does not reproduce, and is left open rather than "fixed".** The drawer is
right-anchored — 0px gap to the layer's right edge at 412, 891 and 320px — in the current source, in
the compiled production bundle in `.next`, and in the CSS the browser actually applies. A report of
the menu opening from the *left* therefore points at the runtime that produced it, not at this code.
The one mobile-only mechanism that was confirmed is the layout-viewport expansion: with a page that
overflows horizontally, the `fixed` overlay layer measured **1601px wide at a 412px viewport**
(desktop emulation never does this), which is why a page can be correct in a desktop
responsive-mode test and wrong on a device. It cannot be corrected in the shell while the page
itself overflows.

---

## 12. Revision 3 — the arrangement replaces the wrap, and the harness stops leaking

The revision-2 CAPTCHA fix (`flex-wrap` + `min-w-[9rem]`) widened the field but still left the
line break to arithmetic: it flipped at ~394px of row, which cannot be read out of the markup and sat
two pixels from the wrong side at a 500px viewport. The row is now a declared grid —
`grid grid-cols-[auto_auto_1fr] gap-2 sm:gap-2.5`:

- **below 640px** the answer spans all three columns on a line of its own, the image and the refresh
  button sharing the line above, so the field becomes the full card width;
- **at and above 640px** — the width at which the card reaches its full 494px — the answer takes the
  remainder column and the original single row returns at its designed 254px field.

Three constants were made honest in the process, each of which the previous markup had got wrong for
a *measured* reason rather than a stylistic one:

- **the refresh button is `w-[44px]`, not `w-11`.** `w-11` is `2.75rem` — 62px at a 140% text scale —
  so the unshrinkable part of the row grew by 18px in a container that does not grow with the user's
  text preference. 44px also happens to be the minimum touch target, so nothing is given up.
- **the image frame is capped at `max-w-[min(176px,calc(100vw-9rem))]`**, the room the card can
  actually offer once the page gutters, the rem-based card padding and the button are paid for. It is
  176px at 412px and wider, 136px at 280px, and 118px at a 320px viewport with 140% text (a 206px
  card) — the case where a fixed 176px frame plus a 44px button cannot fit at all. The bitmap is
  `object-contain` for the same reason the challenge is a bitmap: horizontally squeezing the glyphs
  of a raster CAPTCHA would make it unreadable.
- **the gap is 8px below `sm`**, so the fixed pair plus both gaps is 236px — inside the 238px card at
  a 320px viewport.

Measured across 11 bands (280–1280px, three of them dark/140%): the row's `scrollWidth` equals the
card width in every band and document overflow is 0px, where the wrapped version exceeded the card at
280px and at 320px/140%.

**A harness defect was found by re-running that sweep, and fixed.** `qa-drawer-probe.mjs` seeded
`localStorage` only for the band that asked for it, and pages in one browser context share
`localStorage` — so a `dark` + 140% band leaked into every band after it. It surfaced because the
412px light/100% and 412px dark/140% bands reported *identical* card widths (298px each) where they
must differ; with the clear-before-each-band fix the same pair reports 330px and 298px. Any earlier
or future band list whose themed band is not last was affected.

---

## 13. Revision 4 — the report was against a build older than the source, not against the source

The second pass said the defect "remained; locally fine, but through ngrok not updated". That
statement was correct, and it was about the **delivery chain** rather than about the layout. ngrok
(`leverage-domain-washtub.ngrok-free.dev`) terminates on this host at `127.0.0.1:18080`; the
`aria-staging-edge` container proxies to `host.docker.internal:14000`; `pm2 aria-staging-web` runs
`next start -p 14000` from `apps/web/.next-staging` — a **production build directory**, written only by
`scripts/build-staging.cjs web`. `next dev -p 13000` compiles from source on every request, which is
why the local page was correct while the tunneled page was not.

Measured on the tunnel's own upstream (`127.0.0.1:14000`), the served bundle carried `BUILD_ID`
`WfDlVOOMHU2wxa4HYuLU0`, dated 11/03 19:28 — before every revision in this report — with no
`auto_auto_1fr` class in its CSS, no `max-w-[min(...)]` cap, and no `grid-cols-[auto_auto_1fr]` in its
HTML. The probe read the same numbers the tester photographed: a **90px** field carrying 38px of text,
`usable=false`. After `node scripts/build-staging.cjs web` + `pm2 restart aria-staging-web`
(`BUILD_ID` `Munulx80yrTM-OJ_D3M8o`): 330px / 278px and `usable=true` at a 412px viewport, 298px /
225px in the dark theme at a 140% text scale, the row's `scrollWidth` exactly the card width, 0px of
document overflow — and the drawer's layer height **891px** where the stale bundle measured **0px**.

That 0px is the second defect the stale bundle carried, and the more likely explanation of the phone
report. `.h-viewport` is defined in `src/styles/globals.css` and is **uncommitted** (`git show
HEAD:apps/web/src/styles/globals.css` does not contain it), so a build from 11/03 predates it. A
`position:fixed` layer with no height of its own and only absolutely positioned children collapses to
zero height, and its `overflow-hidden` then clips the panel — a menu that "does not open", with no
horizontal overflow anywhere for a sweep to find. Revision 3's harness was right about geometry and
silent about delivery; this revision closes the delivery half of that.

Recorded for every later change: `node scripts/build-staging.cjs web` **and** `pm2 restart
aria-staging-web` are the two steps between source and a tunneled page. Also corrected in
`qa-drawer-probe.mjs`: it printed its screenshot paths against the default
`qa-output/responsive/probe` even when `RESPONSIVE_OUT` pointed somewhere else — a small lie of
exactly the same kind, in the one tool whose whole job is to be believed.

## 14. Revision 5 — the drawer's inset and its park transform disagreed about direction

Revision 4 explained "the menu does not open" from the stale bundle. The tester then reported the
other half of that original sentence, this time from a device rather than a browser-emulation window:
in **Firefox's responsive mode the drawer opened from the right; on an Android phone in Chrome the
same build opened it from the left.**

The panel was anchored logically and parked physically:

- anchor — `start-0` (`inset-inline-start: 0`), resolved against the panel's own `direction`
- park — `translate-x-full` (`translateX(100%)`), physical, direction-blind

The two describe the same edge only while the panel resolves to `rtl`. Under `ltr` the inset becomes
the **left** edge while the park still pushes `+100%` to the **right** — into the screen instead of
off it. Closed, the layer is `invisible`, so nothing looks wrong; opened, the panel is on the left and
slides in from the left. That is the reported symptom exactly, produced by one build, with no
horizontal overflow for any sweep to find: the layer is `overflow-hidden` and the offending axis is
the one the transform moves along.

Nothing in the app flips the direction — `<html lang="fa" dir="rtl">` is hard-coded in
`app/layout.tsx` and no code sets `documentElement.dir` — so the device-side factor that resolved
differently could not be identified from here; a browser translation pass, an extension, or a wrapper
setting `dir` would each do it. Rather than guess at it, the dependence was removed:

- `src/components/core/CoreShell.tsx` — the panel is `absolute inset-y-0 **right-0**` (was `start-0`)
  with `translate-x-0` / `translate-x-full` unchanged. A physical inset paired with a physical park
  agrees in every direction, and `right` is also the rail's side (the rail is the first flex child of
  an RTL row, so it is always the right-hand column).
- `__tests__/CoreShell.spec.tsx` — pins the pair: `toHaveClass('right-0')` and
  `not.toHaveClass('start-0')` beside the existing `translate-x-full` assertion, so the two halves
  cannot silently diverge again.

Verification: `jest CoreShell.spec.tsx` → **21/21 passed**, `tsc --noEmit` → **0**, prettier clean.
Rebuilt and restarted (`BUILD_ID` `RkniX3LLMyTh_8Stc69cB`); the drawer's own chunk
`/_next/static/chunks/2ekrerw35gi8y.js` contains `inset-y-0 right-0` + `translate-x-full` and **no**
`inset-y-0 start-0` — checked through both `127.0.0.1:18080` and the public ngrok origin, i.e. the
code the browser executes, not just the source.

Still open and it needs the device: whether the phone now opens the drawer from the right. That
comparison is only meaningful after a full tab close, because a restored tab can replay the document
it was holding before the rebuild.

### 14.1 Which direction that panel resolves — measured against the shipped stylesheet

The phone's screenshot was re-read against the markup rather than the symptom, and it answers the
direction question without the device:

- the hamburger is the **first** child of the header's inner flex group (`CoreHeader.tsx`), and that
  group is the header row's first child, so it sits at the inline **start** — the photo has it at the
  top **right**, i.e. that document resolves `rtl`;
- the panel's own content says the same: the brand row is `justify-between` `[brand, close]`
  (`CoreSidebar.tsx`) and the photo has the brand at the right and the close control at the left.

So the page that produced the report resolves `rtl`, while its panel sits at the physical **left**
edge (flush `left: 0`, 280px wide in a ~412px viewport). In an `rtl` document neither the current
anchor (`right-0`, Revision 5) nor the one it replaced (`start-0`) can do that — both resolve to the
right edge there. That leaves exactly two candidates: a document that is not this build (a restored
tab replaying the document it held before the rebuild), or a device-side factor that resolves the
panel's subtree as `ltr` — and the second is excluded by the hamburger's side, because a subtree-level
flip would mirror the header too.

The matrix below was measured in Chromium at 412px against the **app's own compiled CSS**
(`/_next/static/chunks/1ocf8c-gyz1ci.css`), so it is the shipped stylesheet resolving, not a copy of
it. Harness: `apps/web/public/qa-drawer-side.html` (temporary, delete after use).

| document direction | anchor class | open state | closed state (`translateX(100%)`) |
|---|---|---|---|
| `rtl` | `start-0` (old) | `left=132 right=412` → right edge ✅ | `left=412` → off the right, invisible ✅ |
| `rtl` | `right-0` (new) | `left=132 right=412` → right edge ✅ | `left=412` → off the right, invisible ✅ |
| `ltr` subtree | `start-0` (old) | `left=0 right=280` → **left edge** ❌ | `left=280` → **on screen** ❌ |
| `ltr` subtree | `right-0` (new) | `left=132 right=412` → right edge ✅ | `left=412` → off the right, invisible ✅ |

Row three is the report reproduced from one class in one build. Row four is the fix: `right-0` is the
only pairing correct in both directions, which is the property it was chosen for. The parked state of
a left-anchored panel also lands *inside* the viewport, which is why the original complaint carried
both halves — "it opens from the left" **and** "the panel shows before it is asked for".

Two delivery routes were eliminated while hunting the device-side factor, and both are recorded so
they are not re-tried:

- the notification worker cannot serve a stale shell — `public/aria-sw.js` registers no `fetch`
  handler (re-checked in the **served** file, not the source), so a reload always reaches the network;
- the app's document cannot be measured by injecting it into another page — the app sends the strict
  pair `X-Frame-Options: DENY` and `frame-ancestors 'none'`, so it will not frame.

What the device still owes is its own `dir`/engine facts and the bundle it downloads. Both are
printed by `apps/web/public/qa-drawer-side.html`: it reports the viewport / visual-viewport / `dir` /
reduced-motion / service-worker facts, re-runs the four-row matrix above in that engine, opens the
old anchor and the new anchor side by side so the phone itself shows which one comes from the left,
and fetches `/home` plus the drawer chunk with `no-store` to report the code the network delivers.

Operational note found while serving it: a file added under `apps/web/public/` is **404 until the
server is restarted** (`pm2 restart aria-staging-web`). Unlike a source change it needs no rebuild —
but it does need the restart.

### 14.2 Where the fix lives, and the readout the device owes

§14.1 proved the direction matrix against the shipped stylesheet. The device still reported a
left-edge panel, so the next pass stopped reading source and read **what the origins actually serve**
— which also turned up a trap that had been silently distorting earlier checks:

- **The tunnel does not serve `apps/web/.next`.** `scripts/run-staging.cjs` runs `next start` with
  `NEXT_DIST_DIR=.next-staging`, and `apps/web/.next` is the older dev build (`BUILD_ID`
  `wQT4CD265KbHsCHRa99jv`, mtime 11/03 06:07) — its drawer chunk, `423dr82siec4z.js`, still reads
  `inset-y-0 **start-0**`. Any conclusion drawn from a file in `.next` describes a build that is not
  the one under test; every statement below was read over HTTP from the origins the phone uses, or
  from `.next-staging`.
- **The delivered drawer code is the fixed one.** The shell chunk the origins serve (its hash changes
  per build; read it from the page's own script tags) contains `inset-y-0 right-0`, contains no
  `start-0`, and contains no `-translate-x-full` — identical on the staging edge
  (`127.0.0.1:18080`) and on the public ngrok origin.
- **No rule flips the physical insets.** The sheet the app *and* the QA harness load,
  `/_next/static/chunks/1ocf8c-gyz1ci.css` (229,353 bytes), defines `.inset-y-0{inset-block:0}`,
  `.start-0{inset-inline-start:calc(var(--spacing) * 0)}`, `.right-0{right:0}`, `.left-0{left:0}` and
  `.translate-x-full{--tw-translate-x:100%}`. The only `dir=` rule in the entire sheet is
  `html[dir=rtl]{direction:rtl}`: an `rtl`-scoped rewrite of `.right-0`/`.left-0` — the last
  mechanism that could make the fix a no-op on one device — does not exist. This also certifies the
  §14.1 harness, because the classes its four rows exercise are really in the sheet it loads, so the
  rows measure the shipped utilities rather than absent classes falling back to static position.
- **Both entry pages answer `dir="rtl"`.** `/login` and `/home` return 200 from the edge and from the
  public origin with `dir="rtl"`. `/home` HTML carries no panel markup (the drawer panel mounts
  client-side) and an unauthenticated `/home` hands off to `/login`, so the authenticated shell's
  geometry cannot be read off the served document from here.

That leaves the device's own shell as the only place the reported geometry could still be real, so
the instrument now ships **inside it**: `apps/web/src/components/core/CoreDrawerDiag.tsx`
(temporary), mounted in `CoreShell`, is inert unless the URL carries `?diag=drawer`, then prints
verdict / `panel className` / rect / resolved `right`/`left`/`inset-inline-*` / `translate` /
`dir` and both computed directions / `visualViewport` / and the panel's first four ancestors with any
containing-block flag (`transform`, `filter`, `backdrop-filter`, `contain`, `will-change`) — and
opens the drawer itself, so the operator only has to photograph the screen. Verified present in the
served chunk on both origins.

`panel className` is the decisive line of that readout. `start-0` there means the phone executed a
bundle older than the fix; `right-0` **with** a left edge means a containing block, not the anchor,
is placing the panel. Delete the component, its mount line, and `public/qa-drawer-side.html` once the
device answers.


### 14.3 The drawer was never on the wrong side — the page was zoomed out

The device answered §14.2, and it answered the other way round. Read against the component's own
format, the phone's readout (`/home?diag=drawer`, Chrome Android, 1080×2340 at DPR 2.8125 — a 384 CSS
px layout viewport) was:

| line | value | what it rules out |
|---|---|---|
| `panel className=…` | `absolute inset-y-0 **right-0** h-full max-w-full … translate-x-0` | a stale `start-0` bundle: the phone ran the fixed build |
| `panel rect … r=384 w=280 of inner=501` | right edge 384 against an `innerWidth` of 501 | the anchor: `right-0` resolved, it just is not the screen's right edge |
| `panel position=absolute right=0px left=221.333px` | `left` = 501.333 − 280 | the containing block: 501.333 px wide, i.e. the **visual** viewport, not the 384 px layout one |
| `translate=0px`, `transform=none`, `direction=rtl` | parked at the open position, no transform trick | a transform, a wrong direction, or a closed-state offset |
| `visualViewport w=501 scale=0.77 offLeft=0` | 501 = 384 / 0.77 | the page was rendered **zoomed out**, not at its natural scale |
| `docScroller=501` | 117 px more than device-width | in-flow content wider than the layout viewport |

So the drawer is anchored exactly where `right-0` puts it; the *screen* is showing 117 px more page
than the layout viewport has. Chrome Android does that when in-flow content is wider than
`device-width` — it shrinks the whole page to fit it (`scale = layoutWidth / contentWidth =
384/501 = 0.77`) — and a `position: fixed` element then stays glued to the **layout** viewport (384)
instead of the screen (501). The same phenomenon explains the 117 px of dashboard visible to the right
of the open drawer in the operator's screenshot: that strip is the overflowing content, laid out past
the layout viewport's right edge.

Reproduced locally, at scale 1, in the sweep harness's own Chrome (`isMobile` at 384×780, DPR 2.8125),
with one 501 px-wide in-flow element and the app's drawer layer copied in shape
(`fixed; left:0; right:0; overflow:hidden`, `right-0`, 280 px panel):

| variant | `innerWidth` | document scrollWidth | panel rect | resolved `left` | drawer flush with the screen |
|---|---|---|---|---|---|
| 501 px in-flow content, no guard | **501** | **501** | 104..384 | 221px | **no** — the phone, exactly |
| `overflow-x: clip` on the content column | 384 | 384 | 104..384 | 104px | **yes** |
| `overflow-x: hidden` instead | 384 | 384 | 104..384 | 104px | yes |
| fixed layer *inside* the clipped box | 384 | 384 | 104..384 | 104px | yes |

An 11px sticky header measured `w=384 top=0` in every variant, so the guard does not disturb
`position: sticky`.

**The guard therefore ships in the shell**: `CoreShell`'s content column is now
`flex min-w-0 flex-1 flex-col **overflow-x-clip**`. It is the invariant that says *the shell never lets
in-flow content widen the document*, and it is what keeps every fixed layer — the drawer, the
notification popover, toasts — glued to the screen on Android. `clip` and not `hidden`: `hidden` makes
the column a scroll container and would take the header's sticky positioning with it, while `clip`
only clips paint, and fixed children still resolve against the viewport. The guard is a net, not the
repair: the element that is 501 px wide on `/home` is still there, and the same readout names it (its
`OFFENDERS` block prints the widest elements with their rects and, per line, the nearest clipping
ancestor, so `clip=NONE` marks the one that actually drives `docScroll`). Fix it where it lives; keep
the column clip so the next long email, tenant name or unwrapped table cannot re-break the drawer on
a phone.

**Two operational notes.** The readout now also leaves the device: it base64s the same lines and
fetches `/qa-diag-report?part=&len=&data=` twice on its own origin, a path nothing serves (404 by
design) but which still passes through the tunnel, whose inspector on `127.0.0.1:4040` keeps the full
query string — so the report is read with `node %TEMP%\qa-diag-fetch.mjs` instead of a photograph
(a 1,232-character query was captured end to end). And served-truth for the new class is checked with
`node %TEMP%\qa-served-guard.mjs <origin>`: the class must appear in the shell chunk and
`.overflow-x-clip{overflow-x:clip}` in the sheet the page's own `<link>`s name, on both origins.





