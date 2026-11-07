# Aria brand assets

Generated. Do not hand-edit — change
`apps/web/src/components/brand/aria-mark.ts` (or `scripts/brand/brand-svg.cjs`)
and run:

```
node scripts/brand/generate-brand-assets.cjs
```

## Files

| File | Use it for |
| --- | --- |
| `aria-symbol.svg` | Light surfaces: docs, e-mail, decks. Mark only, no wordmark. |
| `aria-symbol-dark.svg` | Dark surfaces (navy backgrounds). |
| `aria-logo-horizontal.svg` | Light surfaces, where there is room for "Aria · BUSINESS PLATFORM". |
| `aria-logo-horizontal-dark.svg` | Same, on dark backgrounds. |
| `aria-logo-persian.svg` | The Persian lockup («آریا» / «پلتفرم یکپارچه کسب‌وکار»), RTL, symbol on the right. |
| `aria-logo-persian-dark.svg` | Same, on dark backgrounds. |
| `aria-logo-monochrome.svg` | One-ink environments: single-colour print, engraving, stencils. |

The app icon lives at `public/icon.svg` plus `icon-192.png`, `icon-512.png` and
`apple-touch-icon.png`; the social card is `public/og-image.png`.

## What NOT to use

- `icon.svg` and the PNG icons are SQUARE TILES. They are app icons, not logos:
  in a header or a lockup they carry a heavy navy block that fights the layout.
  Use the horizontal or Persian lockup there instead.
- Do not recolour or stretch the mark. `aria-logo-monochrome.svg` is the only
  file that is a single ink on purpose.

## In the product

Inside the app, do not reference these files: use `AriaLogo` from
`@/components/brand/AriaLogo`. It renders the mark inline from the same geometry
and sets the wordmark as real HTML text, so it follows the theme, stays selectable
and is announced correctly by screen readers.

## Fonts

The lockup `.svg` files set the wordmark as `<text>` with a Vazirmatn-first
stack, because a logo file must stay editable. A machine without Vazirmatn
substitutes a fallback face — acceptable for docs and print, which is why the
product itself never relies on these files.
