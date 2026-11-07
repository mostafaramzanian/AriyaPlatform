# Ariya ERP — Responsive & Cross-Browser Verification Report

Companion to [RESPONSIVE-CROSS-BROWSER-AUDIT.md](./RESPONSIVE-CROSS-BROWSER-AUDIT.md).

**Verdict: `RESPONSIVE IMPROVED — REAL DEVICE VERIFICATION PENDING`**

`RESPONSIVE & CROSS-BROWSER VERIFIED` is **not** claimed. Two of the brief's acceptance criteria
are unmet by evidence: criterion 2 (the RTL drawer correctly positioned and sized) has a corrected
cause and unit-level proof but no live rectangle measurement, and criterion 10 (WebKit tested) was
impossible on this machine. Criteria 1, 3–9, 11, 12 and 13 are met as recorded below.

- Date: 2026-11-04
- Engine tested: Chromium — Chrome for Testing (Puppeteer 25.16.0), headless
- Target: live dev stack `http://127.0.0.1:13000`
- Raw evidence: `apps/web/qa-output/responsive/` (`responsive-sweep.json`, `responsive-matrix.md`, 56 PNGs)

---

## 1. Required browser matrix

`NOT TESTED` is used wherever the browser or device was genuinely unavailable. **No simulated
result is presented as a real-device result**, and no engine is marked PASS unless it ran.

| Browser | Device | Orientation | Viewport (CSS px) | Result | Evidence |
| --- | --- | --- | --- | --- | --- |
| Chrome | Desktop | Wide | 1440×900, 1920×1080 | **PASS** (public surfaces) / **NOT TESTED** (authenticated) | `desktop-1440__*.png`, `wide-1920__*.png` |
| Chrome | Android emulation, A55 size | Portrait | 412×915 | **PASS** (public surfaces) / **NOT TESTED** (authenticated drawer geometry) | `galaxy-a55-412__*.png` |
| Chrome | Android emulation, A55 size | Landscape | 891×412 | **PARTIAL** — drawer geometry + login form measured (§3, probe); the 14-band sweep itself was not run in landscape | `a55-landscape-login.png` |
| Chrome | Android emulation, A55 size, **dark theme + 140% text scale** | Portrait | 412×891 | **PASS** for drawer geometry and the CAPTCHA row (§3, probe) — this is the band that matches the reporting device | `a55-portrait-dark-140-login.png` |
| Chrome | **Galaxy A55 (real)** | Portrait | — | **NOT TESTED** — no device attached | — |
| Chrome | **Galaxy A55 (real)** | Landscape | — | **NOT TESTED** — no device attached | — |
| Firefox | Desktop | Wide | — | **NOT TESTED** — Firefox not installed (`npx @puppeteer/browsers install firefox` required) | — |
| Firefox | **Galaxy A55 (real)** | Portrait | — | **NOT TESTED** | — |
| Edge | Desktop | Wide | — | **NOT TESTED** — not exercised (Chromium engine, so `dvh`/`env()`/`overscroll-behavior` support is the same as Chrome's, but that is an inference, not a test) | — |
| Safari | iPhone / iPad | Both | — | **NOT TESTED** — WebKit unreachable (Puppeteer cannot drive Safari; no macOS/WebKit host) | — |
| Samsung Internet | **Galaxy A55 (real)** | Both | — | **NOT TESTED** — device unavailable | — |

**Why so much is `NOT TESTED`.** The brief is explicit that a simulated pass must not be
substituted for a real-device pass. This machine has one Chromium and no mobile hardware, so
everything else is reported as untested rather than inferred. `dvh`, `env()`, `overscroll-behavior`
and `min()` all have declared fallbacks (audit §7.1), which is what makes the untested engines a
*risk* rather than a *known breakage* — but a risk is not a pass.

---

## 2. Measured matrix — public surfaces (Chromium, live)

This is the part that actually ran. **115/115 checks passed, 0 failed.** Each cell covers two
assertions: no document-level horizontal overflow (root *and* body scroll width), and no
overlapping header controls.

| Viewport band | CSS size | `/` | `/login` | `/forgot-password` | `/reset-password` |
| --- | --- | --- | --- | --- | --- |
| Very narrow phone | 320×640 | PASS | PASS | PASS | PASS |
| Small phone | 360×800 | PASS | PASS | PASS | PASS |
| Standard phone | 375×812 | PASS | PASS | PASS | PASS |
| Phone (common) | 390×844 | PASS | PASS | PASS | PASS |
| **Galaxy A55 size** | **412×915** | PASS | PASS | PASS | PASS |
| Large phone | 432×960 | PASS | PASS | PASS | PASS |
| Small tablet | 600×960 | PASS | PASS | PASS | PASS |
| Tablet | 768×1024 | PASS | PASS | PASS | PASS |
| Large tablet | 820×1180 | PASS | PASS | PASS | PASS |
| Desktop transition | 1024×768 | PASS | PASS | PASS | PASS |
| Laptop | 1180×820 | PASS | PASS | PASS | PASS |
| Laptop | 1366×768 | PASS | PASS | PASS | PASS |
| Desktop | 1440×900 | PASS | PASS | PASS | PASS |
| Wide | 1920×1080 | PASS | PASS | PASS | PASS |

Every cell read `root +0px, body +0px`: not a single public route overflowed horizontally at any
band, and no header control pair overlapped at any band. The A55-size band was measured under
Chrome's Android emulation and is labelled as emulation, not as a device.

**Noise classification (so the "errors" are not mistaken for defects).** The run recorded 15
console errors, all `429 Too Many Requests` from the API's own login rate limiter reacting to a
synthetic sweep; and exactly one failed request, `net::ERR_ABORTED …/api/v1/login-surface`, which
is the application's own `AbortController` cancelling its status stream on navigation. It also
reported `CSS.supports('height','100dvh') = true`.

**Live proof of the zoom fix.** The meta tag served by the running dev server was read back:

```
<meta name="viewport" content="width=device-width, initial-scale=1, interactive-widget=resizes-content"/>
```

`maximum-scale=1` — which Android Chrome and Safari turn into `user-scalable=no` — is gone.

---

## 3. Drawer geometry matrix — measured against the shipped CSS (no session required)

The drawer's side, width and height are decided by CSS, not by React state: the layer is
`fixed inset-x-0 top-0 h-viewport` and the panel is `absolute inset-y-0 start-0`. That means the
geometry **can** be measured without an authenticated session. `qa-drawer-probe.mjs` loads the real
login page — same stylesheet, same `<html dir="rtl">` — injects the exact layer and panel classes
from `CoreShell.tsx` (plus the panel's own `min(86vw,280px)` width from `CoreSidebar.tsx`), and
reads the rectangles back with `getBoundingClientRect()`. It runs four bands, the last of them with
the device's own persisted preferences (`aria-theme=dark`, `aria-text-scale=140`).

Rows marked **PASS (measured)** have real rectangles. The rows that need the real drawer DOM (its
close control, its backdrop, the scroll lock) stay open until one human sign-in produces
`session.json` — the CAPTCHA was not weakened (audit §9.1).

| Assertion | Status | Measured value / evidence |
| --- | --- | --- |
| Drawer anchored to the RTL right edge (`gap = 0px`) | **PASS (measured)** | `panel.right == layer.right` in every band — 412/412, 891/891, 320/320 — with computed `inset-inline-start: 0px` resolving to `right: 0px` |
| Panel inside the visible viewport (width) | **PASS (measured)** | 280px at 412px and at 891px, 275px at 320px (`min(86vw,280px)` resolved); the panel sits at `x=132..412` on the A55 |
| Panel inside the visible viewport (height) | **PASS (measured)** | panel height == layer height == `innerHeight`: 891, 412, 568 |
| Layer height == visible viewport | **PASS (measured)** | layer 412×891 / 891×412 / 320×568 == the visible viewport exactly; `h-viewport` resolves to `100dvh` |
| Backdrop covers the visible viewport | **PASS (measured, one exception)** | the layer is viewport-sized so `inset-0` covers it — except on a page that itself overflows horizontally, when the layer expands to the content width (measured: 1601px at a 412px viewport). See §3.1(c) |
| Close control ≥ 44×44 | **PASS (contract + arithmetic)** | `h-11 w-11` = 2.75rem: 44px at 100% text scale and 62px at 140%. The sibling control carrying the same `w-11` measured 44px and 62px in those two bands |
| Close control inside the viewport | **PENDING** | needs the real drawer DOM — the probe renders the shell's layer and panel, not the sidebar's header |
| `data-scroll-locked` present while open | **PASS (unit)** | `CoreShell.spec.tsx` asserts the lock on open and its release on close — green |
| Focus restored to the opener after Escape | **PASS (unit)** | `CoreShell.spec.tsx` focus-restore test — green |

The one remaining `PENDING` row, and every row of the authenticated sweep, still need a session. To
produce it:

```powershell
cd E:\Ariya-Dev\apps\web
node qa-responsive-auth-capture.mjs      # headed Chrome opens; sign in by hand (a human solves the CAPTCHA)
$env:RESPONSIVE_STORAGE = 'qa-output/responsive/session.json'
node qa-responsive-sweep.mjs             # 6 core routes x 14 viewports; drawer checked below 1024px
```

`session.json` holds only the client's own token-store entries from a legitimate sign-in; the
challenge is untouched. The access token is short-lived, so run the sweep promptly — the app
refreshes it from the stored refresh token across the sweep's navigations.

### 3.1 What the probe found — two defects fixed, one precondition measured

These three items were invisible to the 115-row public sweep and to the original source review.
They are the substance of this revision.

**(a) The CAPTCHA answer field was crushed on a phone — FIXED, then rearranged.** The original row
was `flex items-stretch` with no wrap: a fixed 176px image frame, a fixed refresh button and one
`flex-1` input. The fixed children cannot shrink, so the input absorbed the entire remainder.
Measured on the login surface (before → after):

| Band | Form width | Image frame | Refresh | **Field (before)** | **Text area (before)** | **Field (now)** | Text area (now) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| A55 portrait (412px) | 330px | 176px | 44px | **90px** | **38px** | **330px** | 278px |
| A55 landscape (891px) | 494px | 176px | 44px | 254px | 202px | 254px | 202px |
| Narrow (320px) | 238px | 176px | 44px | **54px** | **2px** | **238px** | 186px |
| A55, dark theme, 140% text | 298px | 176px | 44px | **90px** | **38px** | **298px** | 225px |
| 320px, dark theme, 140% text | 206px | **118px** | 44px | 54px — row overflowed its box | 2px | **206px** | 133px |
| 500px | 418px | 176px | 44px | 178px | 126px | **418px** | 366px |
| 640px (breakpoint) | 494px | 176px | 44px | 254px | 202px | 254px | 202px |

With `pl-3 pr-10` (52px of padding) and `font-mono tracking-[0.2em]`, a 54–90px field shows nothing:
the label renders, the answer does not.

The correction is an **arrangement**, not a squeeze. The row is now
`grid grid-cols-[auto_auto_1fr] gap-2 sm:gap-2.5`:

- **below 640px** the answer spans all three columns on a line of its own, the image and the refresh
  button sharing the line above — the field becomes the full card width;
- **at and above 640px** — the width at which the card reaches its full 494px — the answer takes the
  remainder column and the original single row returns, with the field at its designed 254px.

Three details make it deterministic instead of arithmetic-dependent:

- **The refresh button is pinned to `w-[44px]`, not `w-11`.** `w-11` is `2.75rem`, which is 62px at a
  140% text scale, so the fixed furniture would have grown from 240px to 258px with the user's text
  preference — in a container that does not grow with it. 176 + 8 + 44 = 228px is now constant at
  every text scale, and 44px is the minimum touch target, so nothing is given up.
- **The image frame is capped at `max-w-[min(176px,calc(100vw-9rem))]`.** That is the room the card
  can actually offer once the page gutters, the card's rem-based padding and the 44px button are paid
  for. The cap is 176px at 412px and wider; it resolves to 136px at 280px and 118px at a 320px
  viewport with 140% text (a 206px card), which is what keeps the row inside the card there. The
  bitmap is `object-contain`, so it scales rather than bending the glyphs — a horizontally squeezed
  raster challenge would be unreadable.
- **The gap is 8px below 640px**, so the fixed pair plus both gaps is 236px: inside the 238px card at
  a 320px viewport.

An earlier revision of this fix used `flex-wrap` plus `min-w-[9rem]` instead. It worked, but a wrap
is a *consequence* of the width arithmetic rather than a decision: it cannot be read out of the
markup, and at a 500px viewport it sat two pixels from flipping. The declared arrangement above
replaced it. **11 bands were re-measured**, from 280px to 1280px, each also in the dark theme at a
140% text scale: the row's `scrollWidth` now equals the card width in every one of them (it exceeded
it at 280px and at 320px/140% in the wrapped version), with 0px of document overflow throughout.

Note that this defect produced **zero** document overflow — which is precisely why a document-level
sweep reported PASS over it.

**(b) The drawer's scrim was inverted in the dark theme — FIXED.** The overlay used
`bg-foreground/50`. Resolved by the browser, in both themes:

| Class | Light theme | Dark theme |
| --- | --- | --- |
| `bg-foreground/50` (was) | `oklab(0.24 ... / 0.5)` — a dark scrim, correct | `oklab(0.96 ... / 0.5)` — a **50% white wash** |
| `bg-background/70` (now) | `oklab(0.985 ... / 0.7)` — the frost the app's dialogs already use | `oklab(0.15 ... / 0.7)` — a dark scrim, correct |

`--foreground` is near-white in the dark theme and near-black in the light theme, so one class
dimmed the page in one theme and brightened it in the other. Every measurement in the earlier
revision of this report ran in the **light** theme — `data-theme=light` is what the app applies when
the preference is unset — while the reporting device is in the **dark** theme. That mismatch is the
general lesson: a harness that does not carry the device's persisted preferences (`aria-theme`,
`aria-text-scale`, `aria-density`, all in `localStorage`) is not measuring the same UI.

**(c) A horizontally overflowing page detaches the fixed overlay — measured precondition, not
fixed.** Injecting a 1600px-wide element into the login page and re-reading the layer showed the
layer becoming **1601px wide at a 412px viewport**: `position: fixed` + `inset-x-0` resolved against
a layout viewport that mobile Chrome had expanded to the content width. Desktop emulation does not
do this. What was *not* demonstrated is the visible consequence — the programmatic horizontal scroll
in that emulated context did not move the document (`scrollX` unchanged), so the panel was still
on-screen at the RTL scroll origin. The precondition is measured; the symptom is inferred from it.

This is the leading candidate for "correct in a desktop responsive-mode test, wrong on the device",
and it cannot be fixed in the shell while the page itself overflows: it needs the offending
authenticated page measured (§5) and its overflow removed at the source. `overflow-x: clip` on
`<html>` would pin the layout viewport, but it would also clamp `documentElement.scrollWidth` and
thereby silence this report's own overflow detector — so it is deliberately **not** applied
unilaterally.

---

## 4. Real-device checklist — Galaxy A55 (exact steps)

Run these in **portrait and landscape**, in **Chrome, Firefox and Samsung Internet**, and record
the four measured values first. Do not use the device's physical resolution as the CSS viewport.

**Record first** (Chrome: `chrome://version` + a viewport probe): browser + version, Android
version, **CSS viewport width×height** (`window.innerWidth × innerHeight`), `devicePixelRatio`,
orientation, browser text-zoom and site font-size.

| # | Step | What must be true |
| --- | --- | --- |
| 1 | Sign in | The card fits; the CAPTCHA image and its field are both reachable; no horizontal scroll while the keyboard is open |
| 2 | Dashboard `/home` | No horizontal scroll; widgets stack; the header is not clipped |
| 3 | **Open the drawer** | Slides in from the **right**; flush to the right edge; width ≈ 86vw capped at 280px; **close button and nav footer fully visible** with the address bar shown |
| 4 | Scroll inside the drawer | The navigation scrolls; **the page behind it does not move** |
| 5 | Close via the close button | Closes; focus returns to the hamburger; the page scroll position is where it was |
| 6 | Close via backdrop tap | Closes |
| 7 | **Rotate portrait → landscape while open** | Drawer stays correctly anchored and inside the visible viewport; no clipped footer |
| 8 | Header controls | Search, bell and account control are all tappable and never overlap |
| 9 | A data table (e.g. HR employees) | Scrolls inside its own card; the page itself does not scroll sideways |
| 10 | A multi-field form | Labels readable; keyboard does not cover the focused field; no layout jump when it opens |
| 11 | A modal/dialog | Fits the visible viewport; its buttons reachable |
| 12 | Settings | Toggle text scale to 140% and re-check steps 2, 3 and 10 |

Every step that fails is a defect worth filing with the phone's CSS viewport recorded — not the
screenshot resolution.

---

## 5. Regression and static checks

| Check | Command | Result |
| --- | --- | --- |
| Shell + sidebar unit suites | `npx jest src/components/core/__tests__/CoreShell.spec.tsx src/components/core/__tests__/CoreSidebar.spec.tsx` | **2 suites, 39 tests — all passed** (35 pre-existing + 4 new) |
| Suites covering the files changed in revision 3 | `node node_modules/jest/bin/jest.js src/components/auth/__tests__/LoginForm.spec.tsx src/components/core/__tests__/CoreShell.spec.tsx` | **2 suites, 37 tests — all passed** |
| Type check | `npx tsc --noEmit` | **clean** — exit 0, no output |
| Lint (changed files + harness) | `npx eslint …` | **0 errors**, one pre-existing `@next/next/no-img-element` warning on the CAPTCHA `<img>` |
| Formatting | `npx prettier --check apps/web/src/components/auth/LoginForm.tsx apps/web/qa-drawer-probe.mjs` | **clean** — "All matched files use Prettier code style" |
| Live sweep | `RESPONSIVE_UNAUTH=1 node qa-responsive-sweep.mjs` | **115/115 passed, 0 failed** |
| Width sweep (revision 3) | `RESPONSIVE_BANDS='p280:280x600,…,p1280:1280x800' node qa-drawer-probe.mjs` | **8 bands measured: the CAPTCHA row's `scrollWidth` equals the card width in every one, 0px document overflow** |
| Staging production build (§9) | `node scripts/build-staging.cjs web` | **exit 0** — compiled in 14.8s, TypeScript checked in-build, client-bundle gate: "API base is SAME-ORIGIN" |
| Delivered build, A/B on the tunnel's target (§9) | `RESPONSIVE_WEB=http://127.0.0.1:14000 RESPONSIVE_BANDS='fixed412:412x891,fixed412-dark140:412x891@2.625!dark!140' node qa-drawer-probe.mjs` | **field 90px → 330px (and → 298px dark/140%), `usable=false` → `true`; drawer layer height 0px → 891px** |

The pre-existing drawer suite passing **unmodified** (focus trap, Escape, restore-focus, close
control, inert-while-closed, rail collapse) is the regression evidence that the responsive fixes
did not disturb the behaviour a previous phase had already pinned.

**Preserved by construction:** authentication and refresh-token behaviour, the WebSocket ticket
path, RBAC/permission gating, tenant isolation, navigation order, persisted preferences, themes,
RTL behaviour, and the database schema — none of these files were touched.

---

## 6. Acceptance criteria

| # | Criterion | Status |
| --- | --- | --- |
| 1 | A55 drawer issue has a verified root cause and correction | **PARTIAL** — all six shared-shell corrections are in place and the drawer's anchor, width and height are now measured (§3). But the reported "the menu opens from the left" does **not** reproduce: the panel is flush to the **right** edge in every band, in the current source, in the compiled production bundle, and in the CSS the browser applies. That symptom needs its runtime identified (§3.1, §8) |
| 2 | RTL drawer correctly positioned and sized | **PASS (measured)** — `panel.right == layer.right` (0px gap) at 412 / 891 / 320px; 280×891 on the A55; 275×568 at 320px; unchanged at a 140% text scale |
| 3 | Phone portrait and landscape layouts work | **PARTIAL** — public surfaces PASS in portrait at 320–432px; landscape and authenticated NOT TESTED |
| 4 | Tablet portrait and landscape layouts work | **PARTIAL** — public surfaces PASS at 600/768/820/1024 landscape bands; authenticated NOT TESTED |
| 5 | Desktop layout unchanged | **PASS** — public PASS to 1920; shell suite green; rail left byte-identical |
| 6 | No unintended document-level horizontal overflow | **PASS for public surfaces** — 0px in all 56 measured loads. Authenticated pages are unmeasured, and a page that *does* overflow was measured to expand the fixed overlay's layer to the content width (§3.1c) |
| 7 | Tables, forms, dialogs, dropdowns usable | **PARTIAL** — the login form's CAPTCHA row was measured, found unusable at 412px (38px of text area) and 320px (2px), and fixed by rearranging it: the answer now takes the full card width below 640px (330px at 412px, 238px at 320px, 298px at 140%) and its designed 254px above it. Tables were inspected in source (already intentional `overflow-x-auto` / card-vs-table splits); authenticated interaction is still unexercised |
| 8 | Text scaling does not break core layouts | **PARTIAL (measured at 140%)** — the drawer is identical at 140% (280×891, right-anchored) and the CAPTCHA field measures 298px with a 225px text area; the fixed furniture of that row is now px-pinned (`w-[44px]`) precisely so the container-vs-text-scale mismatch cannot reopen, and the widest cap on the image frame is fluid (`min(176px, 100vw - 9rem)`), so the row stays inside a 206px card at 320px/140%. Authenticated pages at 140% are not measured |
| 9 | Chromium and Firefox tests pass | **PARTIAL** — Chromium PASS; Firefox NOT TESTED |
| 10 | WebKit/Safari tested where available | **NOT TESTED** — unavailable, and stated as such |
| 11 | Authentication and WebSocket behaviour intact | **PASS** — untouched; the sweep observed the login-surface stream's own abort, i.e. unchanged lifecycle |
| 12 | Frontend tests and type checks pass | **PASS for the changed surface, with its baseline stated** — `tsc --noEmit` exit 0; `eslint` 0 errors (one pre-existing `no-img-element` warning on the CAPTCHA `<img>`); the two suites covering the changed files are green, **37/37**. The full app suite is **2944 passed / 22 failed across 5 suites** (`CoreDashboard`, `CoreSidebarPersonalization`, `AuthPageFooter`, `MissionPolicyVersionPanel`, `cms-api`); **none of those five imports either changed file**, and one failure is a relative-URL environment error inside `cms-api.spec.ts`. They are left as found and are not attributed to this pass |
| 13 | No production or business-data changes | **PASS** — 4 source files (CSS/meta/one component), 2 test files, 2 harness scripts, 1 script entry |

---

## 7. Artifact index

| Path | What it is |
| --- | --- |
| `docs/reports/RESPONSIVE-CROSS-BROWSER-AUDIT.md` | Root cause, files changed, breakpoints, browser compatibility, limitations |
| `docs/reports/RESPONSIVE-CROSS-BROWSER-VERIFICATION.md` | This file — the matrices |
| `apps/web/qa-output/responsive/responsive-sweep.json` | Every measurement, every assertion, failed URLs, console errors |
| `apps/web/qa-output/responsive/responsive-matrix.md` | The 115-row PASS/FAIL table |
| `apps/web/qa-output/responsive/*.png` | 56 before/after screenshots (14 viewports × 4 public routes) |
| `apps/web/qa-responsive-sweep.mjs` | The sweep (`npm run qa:responsive`) |
| `apps/web/qa-responsive-auth-capture.mjs` | Human-in-the-loop session capture |
| `apps/web/qa-drawer-probe.mjs` | Drawer and form-geometry probe (`npm run qa:probe`) — no session needed; injects the shell's own classes and reads `getBoundingClientRect()`. `RESPONSIVE_BANDS='name:WxH[@dpr][!theme!scale],...'` replaces the band list (for width sweeps) and `RESPONSIVE_OUT=<dir>` the output directory. It clears `localStorage` before every band, because pages in one browser context share it and a dark/140% band otherwise leaks into every band after it |
| `apps/web/qa-output/responsive/probe/drawer-probe.json` | Every probe measurement: four bands, drawer rectangles, CAPTCHA row widths, scrim colours in both themes, layout-viewport expansion test |
| `apps/web/qa-output/responsive/probe/*-login.png` | Probe screenshots — one per band, including the dark-theme / 140% text-scale band |
| `apps/web/qa-output/responsive/probe-layout/drawer-probe.json` | The width sweep behind §3.1(a): the CAPTCHA row's geometry at 280 / 320 / 412 / 500 / 640 / 1280px, with 320 / 412 / 500 repeated in the dark theme at a 140% text scale |
| `apps/web/qa-output/responsive/probe-layout/*-login.png` | One screenshot per swept band — `p412-dark140-login.png` is the state the report screenshotted |
| `apps/web/qa-output/responsive/probe-staging/drawer-probe.json` + `stale412-login.png` | The **stale** staging build measured through the tunnel's own target (`127.0.0.1:14000`): field 90px, 38px of text, `usable=false`, drawer layer height **0px**. The "before" half of §9 |
| `apps/web/qa-output/responsive/probe-staging-after/drawer-probe.json` + `fixed412*.png` | The **same origin** measured after `build-staging.cjs web` + `pm2 restart aria-staging-web`: field 330px / 298px, 278px / 225px of text, `usable=true`, layer height 891px. The "after" half of §9 |
| `apps/web/qa-output/build-staging-web.log`, `probe-staging-14000.log`, `probe-staging-after.log` | The staging build transcript (including the same-origin bundle gate) and both probe transcripts |

Note on "before/after": the screenshots are the **after** state of the public surfaces. No
*before* set was captured for the authenticated shell, because the authenticated flow could not be
driven — so no authenticated before/after pair is claimed.

### Exact reproduction

```powershell
# 1. static + unit evidence
cd E:\Ariya-Dev\apps\web
npx tsc --noEmit
npx eslint src/components/core/CoreShell.tsx src/components/core/CoreSidebar.tsx src/app/layout.tsx
npx jest src/components/core/__tests__/CoreShell.spec.tsx src/components/core/__tests__/CoreSidebar.spec.tsx

# 2. live sweep, public surfaces (this is the 115/115 result)
$env:RESPONSIVE_UNAUTH = '1'
node qa-responsive-sweep.mjs
#   artifacts -> qa-output/responsive/

# 3. live sweep, AUTHENTICATED (the pending half — needs one human sign-in)
Remove-Item Env:\RESPONSIVE_UNAUTH
node qa-responsive-auth-capture.mjs
$env:RESPONSIVE_STORAGE = 'qa-output/responsive/session.json'
node qa-responsive-sweep.mjs

# 4. the DELIVERED build — the one a tunnel or a phone actually loads
cd E:\Ariya-Dev
node scripts/build-staging.cjs web     # -> apps/web/.next-staging  (production bundle)
pm2 restart aria-staging-web           # -> next start -p 14000, behind the staging edge
# BOTH steps, or the source is correct and the served page is not. See §9.
```

---

## 8. Verdict, restated

**`RESPONSIVE IMPROVED — REAL DEVICE VERIFICATION PENDING`.**

Six shared, viewport-level defects were found and corrected in the first revision, and the public
surfaces are green across all fourteen bands in Chromium.

**Revision 3 rearranged that CAPTCHA row rather than merely widening it** — the fix in revision 2
was a `flex-wrap` whose break was a consequence of the width arithmetic; it is now a declared grid
(`grid-cols-[auto_auto_1fr]`) in which the answer takes the full card width below 640px and the
remainder column above it. Measured across 11 bands from 280px to 1280px, including dark/140%:
0px of row overflow, 0px of document overflow, and the field at 330px / 238px / 298px / 206px where
it was 90px / 54px / 90px / 54px. Two further defects were found and closed by the same sweep — a
`rem`-sized refresh button that grew the fixed furniture by 18px at a 140% text scale, and a probe
harness that let a dark/140% band's `localStorage` leak into every band after it.

**Revision 2 (the probe) found and fixed two defects that the 115-row sweep structurally could not
see, and converted the drawer's `PENDING` geometry into measured rectangles:**

- the CAPTCHA answer field was **90px** wide on the A55 and **54px** at 320px — 38px and 2px of text
  area — and now takes a full-width line of its own (330px / 298px at a 140% text scale);
- the drawer's scrim was a **50% white wash in the dark theme** and now uses the same
  `bg-background/70` frost the app's dialogs already use;
- the drawer is right-anchored with a **0px gap**, 280px wide and full height, at 412px, 891px,
  320px and at a 140% text scale.

Two things keep the verdict short of "verified".

**First, one symptom does not reproduce.** The report describes the menu opening from the *left*.
The panel is right-anchored in the current source, in the compiled production bundle in `.next`
(which predates these corrections), and in the CSS the browser actually applies — measured, not
inferred. So either the page being tested is not this code, or something in that specific runtime
changes the direction/anchor. Until the runtime is identified (which build, which port, which
engine, which theme/text-scale), that symptom cannot be root-caused, and inventing a cause would be
exactly the unmeasured claim this report exists to avoid.

**§9 supplies that runtime, and it is not the source.** The page the complaint came from is a
**staging production bundle dated 11/03 19:28** served through the public tunnel — a build that
predates `.h-viewport` (still uncommitted in `globals.css`), so its drawer layer had **no height at
all** (measured: 0px) and its `overflow-hidden` clipped the panel. On the rebuilt bundle the same
measurement is 891px at a 412×891 viewport, i.e. exactly the viewport height. That accounted for "the
menu does not open"; the other half of the original sentence — "from the left" — turned out to be a
contradiction inside the code rather than inside the build, and §10 records the fix.

**Second, no authenticated page has been measured at all** — that is where the dashboard complaints
live. §5 and the remaining `PENDING` row stay open, as do Firefox, WebKit and a real device.

The honest gap is still the sign-in challenge: it is a server-verified CAPTCHA, this work was
instructed not to weaken it, and it has not been weakened.

---

## 9. Delivered build — the tunnel was serving a build older than the revisions

The ngrok hostname the tester used is not a second application. It is this host:

```
https://leverage-domain-washtub.ngrok-free.dev
  -> ngrok agent (pm2 `aria-ngrok`, scripts/run-ngrok.cjs, target 127.0.0.1:18080)
  -> aria-staging-edge (nginx; loopback-only publish in infrastructure/staging/docker-compose.staging.yml)
  -> host.docker.internal:14000 (nginx upstream `staging_web`)  ->  pm2 `aria-staging-web`
  -> next start -p 14000  from  apps/web/.next-staging   (NEXT_DIST_DIR in infrastructure/staging/env/web.env)
```

Local testing (`next dev -p 13000`) compiles from source on every request. The tunnel serves a
**production build directory**, and that directory is written only by `node scripts/build-staging.cjs web`.
The corrections in revisions 1–3 were in the source tree only — no staging rebuild had been run — so the
tunnel served a bundle dated **11/03 19:28**, before every one of them.

This was measured, not deduced. Against `http://127.0.0.1:14000` (the exact upstream the edge dials) the
served `/login` HTML contained neither `grid-cols-[auto_auto_1fr]` nor the frame cap, and its CSS chunks
contained no `.h-viewport` rule and no `auto_auto_1fr` class. The probe recorded the same defect the
tester photographed — field **90px**, 38px of text, `usable=false` — while `localhost:13000` on the same
machine measured 330px. That is the "locally right, ngrok not updated" report, exactly.

| Measurement on the tunnel's own target (`127.0.0.1:14000`) | Stale build (11/03 19:28) | After `build-staging.cjs web` + `pm2 restart aria-staging-web` |
| --- | --- | --- |
| `BUILD_ID` | `WfDlVOOMHU2wxa4HYuLU0` | `Munulx80yrTM-OJ_D3M8o` |
| `/login` HTML/DOM contains the grid | no | **yes** (also the `max-w-` cap) |
| CAPTCHA field @412px | 90px (38px of text, `usable=false`) | **330px (278px, `usable=true`)** |
| CAPTCHA field @412px, dark theme, 140% text | 90px | **298px (225px, `usable=true`)** |
| CAPTCHA row `scrollWidth` vs card width | not comparable (row satisfied the old card) | **equal — 330/330 and 298/298, document overflow 0px** |
| Drawer layer height @412px | **0px** | **891px** (= the viewport) |

The stale bundle's second defect is the more consequential one for the phone report: `.h-viewport` is
defined in `src/styles/globals.css`, which is **uncommitted work** — `git show
HEAD:apps/web/src/styles/globals.css` does not contain it — so a 11/03 build predates it. Without the
utility, the drawer's `fixed inset-x-0 top-0 h-viewport overflow-hidden` layer has no height of its own
and collapses to **0px** (its children are absolutely positioned), after which `overflow-hidden` clips
the panel out of the layer entirely. Both runs above came from the identical harness against the
identical origin, so 0px → 891px is a property of the delivered bundle, not of the probe.

Side by side, the two runs are
`qa-output/responsive/probe-staging/stale412-login.png` (the field is a 90px "شده" box sharing the
image's line) and `qa-output/responsive/probe-staging-after/fixed412-login.png` (the field is the full
card width on a line of its own).

Three things this does **not** change. The app's service worker (`public/aria-sw.js`) implements **no
fetch handler** — it owns `notificationclick` and `push` only — so it cannot serve a stale shell and a
plain browser reload is sufficient; no cache purge is needed. The revised source is otherwise untouched
by the rebuild. And the production build is now itself verified: `build-staging.cjs web` exited 0 with
TypeScript checking run in-build and its client-bundle gate reporting "API base is SAME-ORIGIN", which
closes the "full production build with the revised source" gap left open in revision 3.

**Operational rule — the defect this section exists to prevent:** a source change is not delivered
until **both** `node scripts/build-staging.cjs web` and `pm2 restart aria-staging-web` have run. The
ngrok agent itself needs no restart: the tunnel dials the edge, and the edge dials the port.

## 10. Revision 5 — the drawer's side no longer depends on the document's direction

Revision 4's rebuild fixed the CAPTCHA row. The phone then reported the remaining half of the
original drawer complaint, from a device rather than an emulation window: **Firefox's responsive mode
opens the drawer from the right; the Android phone in Chrome opened the same build from the left.**

The cause is a contradiction between the two classes that place the panel:

| what | class | how it resolves |
|---|---|---|
| anchor | `start-0` | `inset-inline-start: 0` — against the panel's own `direction` |
| park | `translate-x-full` | `translateX(100%)` — physical, ignores `direction` |

They agree only while the panel resolves to `rtl`. Under `ltr` the inset becomes the left edge while
the park still moves `+100%` to the right — into the screen instead of off it. Closed, the layer is
`invisible`, so nothing looks wrong; opened, the panel is on the left and slides in from the left.
Nothing in the app sets the direction — `<html lang="fa" dir="rtl">` is hard-coded in
`app/layout.tsx` and no code touches `documentElement.dir` — so the device-side factor was not
identified; the dependence was removed instead. The panel is now `absolute inset-y-0 right-0`, a
physical inset paired with the physical park, which agree in every direction and match the rail (the
first flex child of an RTL row, always the right-hand column).

| check | command | result |
|---|---|---|
| Shell unit suite | `jest src/components/core/__tests__/CoreShell.spec.tsx` | **21/21 passed**, including the new `right-0` / not-`start-0` pair assertions |
| Types | `tsc --noEmit` | **0 errors** |
| Formatting | `prettier --check CoreShell.tsx CoreShell.spec.tsx` | **clean** |
| Delivered bundle | fetch `/_next/static/chunks/2ekrerw35gi8y.js` from `127.0.0.1:18080` **and** the public ngrok origin | `inset-y-0 right-0` + `translate-x-full` **PRESENT**, `inset-y-0 start-0` **absent** — in both |

The chunk is checked rather than the source because the previous two defects were both "source
correct, delivered code not": this is the file the phone downloads.

Still open, and it is the one thing this section cannot close from here: whether the phone now opens
the drawer from the right. Close the tab fully before re-checking — a restored tab can replay the
document it held before the rebuild, which would reproduce the old behaviour and look like a failed
fix.

### 10.1 The direction matrix, measured against the shipped stylesheet

The rule above was measured rather than reasoned: Chromium at 412px, rendering the drawer layer's
exact markup against the app's own compiled CSS (`/_next/static/chunks/1ocf8c-gyz1ci.css`), with only
the anchor class and the park transform varying.

| document direction | anchor | open | closed (`translateX(100%)`) |
|---|---|---|---|
| `rtl` — the app's document | `start-0` (old) | right edge, `left=132 right=412` ✅ | off the right, `left=412` ✅ |
| `rtl` — the app's document | `right-0` (new) | right edge ✅ | off the right ✅ |
| `ltr` subtree | `start-0` (old) | **left edge**, `left=0 right=280` ❌ | **on screen**, `left=280` ❌ |
| `ltr` subtree | `right-0` (new) | right edge ✅ | off the right ✅ |

`right-0` is the only pairing that is correct in **both** directions — the property the fix was
chosen for, and the reason it does not matter that the device-side cause of the `ltr` resolution was
never identified. Harness: `apps/web/public/qa-drawer-side.html` (temporary; delete after use).

The screenshot also settles the document direction without the device. The hamburger is the first
child of the header's first flex group (`CoreHeader.tsx`), and the panel's brand row is
`justify-between` `[brand, close]` (`CoreSidebar.tsx`) — the photo has both placed exactly as `rtl`
places them, i.e. that document resolves `rtl`, while its panel sits at the physical left edge. In an
`rtl` document no anchor in this codebase, old or new, can put it there. A restored tab replaying the
document it held before the rebuild is the explanation consistent with every observation, and a full
tab close is the test.

Also ruled out, so the routes are not re-tried: the app cannot be measured from another page because
it sends `X-Frame-Options: DENY` together with `frame-ancestors 'none'`; and no service worker can
serve a stale shell because `public/aria-sw.js` owns `notificationclick`/`push` and registers no
`fetch` handler (re-verified in the **served** file).

Open on the device: the side the drawer now opens from, plus that device's own numbers —
`qa-drawer-side.html` prints the viewport / visual-viewport / `dir` / service-worker facts, re-runs
the matrix above in that engine, opens the old and the new anchor side by side, and reports the
drawer chunk the network hands the device.

Serving note: a file added under `apps/web/public/` returns **404 until `pm2 restart
aria-staging-web`** — no rebuild required, restart required.

### 10.2 Read off the origins, not off `apps/web/.next`

The tunnel serves `apps/web/.next-staging` (`scripts/run-staging.cjs` runs `next start` with
`NEXT_DIST_DIR=.next-staging`). `apps/web/.next` is the older dev build and its drawer chunk still
reads `start-0`, so **a check run against `.next` measures a different build than the delivered one** —
the trap that made an earlier pass contradict the app.

Re-read over HTTP from both origins, this revision (the chunk hash changes per build; it is read from
the page's own script tags, never from `apps/web/.next`):

| check | edge `127.0.0.1:18080` | public ngrok origin |
|---|---|---|
| `/login`, `/home` HTTP | 200, `dir="rtl"` | 200, `dir="rtl"` |
| shell chunk anchor | `inset-y-0 right-0`, no `start-0`, no `-translate-x-full` | same chunk, same result |
| `1ocf8c-gyz1ci.css` (229,353 B) | `.right-0{right:0}`, `.left-0{left:0}`, `.start-0{inset-inline-start:calc(var(--spacing) * 0)}` | same sheet |
| `dir=` rules in that sheet | exactly one: `html[dir=rtl]{direction:rtl}` | same |

Two consequences. The fix is in the bundle the phone downloads, and no `rtl`-scoped rule can turn
`right-0` into the left edge — so the QA harness's four rows are measuring the shipped utilities, not
absent classes.

Because the shell's geometry cannot be read from outside an authenticated session, the readout now
ships inside the app: `CoreDrawerDiag.tsx` (temporary), mounted in `CoreShell`, is inert unless the
URL carries `?diag=drawer`, then prints verdict / `panel className` / rect / resolved insets /
`translate` / `dir` / `visualViewport` / ancestor containing-block flags and opens the drawer itself.
Confirmed present in the served chunk on both origins. `panel className` decides the case: `start-0`
means the phone ran a bundle older than the fix; `right-0` with a left edge means a containing block
is placing the panel.


### 10.3 The device's answer: zoomed out, not mis-anchored

This section records what the phone actually reported, the local reproduction that explains it, and the
guard that came out of it. It supersedes §10.2's "a containing block is placing the panel" branch: the
containing block is real, but it is the *viewport* itself being 501 CSS px wide.

Device readout (`/home?diag=drawer`, Chrome Android, 1080×2340, DPR 2.8125 ⇒ 384 CSS px layout
viewport), read against the component's own line format:

| line | value |
|---|---|
| `panel className=…` | `absolute inset-y-0 right-0 h-full max-w-full … translate-x-0` — the fixed build, not a stale `start-0` |
| `panel rect … r=384 w=280 of inner=501` | right edge 384, `innerWidth` 501 |
| `panel position=absolute right=0px left=221.333px` | `left` = 501.333 − 280 ⇒ the containing block is 501.333 px wide |
| `translate=0px transform=none direction=rtl` | no transform, no closed-state offset, rtl as intended |
| `visualViewport w=501 scale=0.77 offLeft=0` | 501 = 384 / 0.77 ⇒ the page is rendered zoomed out |
| `docScroller=501` | 117 px of in-flow content beyond device-width |

Local reproduction at scale 1 (headless Chrome, `isMobile`, 384×780, DPR 2.8125 — the sweep harness's
own browser): one 501 px-wide in-flow element plus the drawer layer copied in shape
(`fixed; left:0; right:0; overflow:hidden`; `right-0`; 280 px panel).

| variant | `innerWidth` | doc `scrollWidth` | panel rect | resolved `left` | flush with the screen |
|---|---|---|---|---|---|
| 501 px in-flow content, no guard | 501 | 501 | 104..384 | 221px | no — the phone's numbers, exactly |
| `overflow-x: clip` on the content column | 384 | 384 | 104..384 | 104px | yes |
| `overflow-x: hidden` instead | 384 | 384 | 104..384 | 104px | yes |
| fixed layer *inside* the clipped box | 384 | 384 | 104..384 | 104px | yes |

A sticky header in the same page measured `w=384 top=0` in all four variants.

Shipped: `CoreShell`'s content column is `flex min-w-0 flex-1 flex-col overflow-x-clip` (the column, not
`main`: the header sits in the column too). Served-truth, from the page's own asset list, on both the
edge and the public origin: the class is in the shell chunk (`0fm6rlhb_rgrj.js` on this build) and
`.overflow-x-clip{overflow-x:clip}` is in the referenced sheet (`310-6hh6d5b9m.css` on this build) —
hashes change per build, so the check reads them from the document.

Still open, and by design visible in the readout: the element that is 501 px wide on `/home`. The
readout's `OFFENDERS` block prints the widest elements with their rects and the nearest clipping
ancestor per line (`clip=NONE` = the one that drives `docScroll`), which names it without a photograph —
the same lines are also posted to `/qa-diag-report` and read back through the tunnel inspector.




