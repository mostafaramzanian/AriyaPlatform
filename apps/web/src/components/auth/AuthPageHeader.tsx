import { SiteHeader } from '@/components/common/SiteHeader';

/**
 * THE SIGN-IN PAGE'S CHROME — three lines of JSX, on purpose.
 *
 * WHY THIS IS NO LONGER A HEADER OF ITS OWN. The obsidian bar stopped being private to this flow:
 * the operator asked the public site's header to look like this one («هدر کل سایت را مشابه صفحه
 * لاگین کن»), so the bar moved to `components/common/SiteHeader` and BOTH surfaces render it. ux-copy:allow verbatim operator quotation, not UI copy
 * Keeping a copy here would have reproduced, deliberately, the drift that extraction removes — the
 * six nav labels, the skin, the `xl` breakpoint and the badge's colour table would each have had to
 * be edited twice, and the second edit is the one that gets forgotten.
 *
 * WHAT STAYS HERE IS THE ONE THING THAT IS NOT SHARED: on the sign-in page the badge must publish
 * even a NON-answer (`onUnknownStatus="announce"`), because "can I sign in right now?" is the
 * question this page exists to answer. A marketing page stays silent instead — see `SiteHeader`.
 *
 * `LoginServiceStatusPill` is re-exported for the reason it was always exported from here: a surface
 * that needs the badge OUTSIDE the bar should get the one component that renders the platform's own
 * sentence, not a second reading of it.
 */
export { LoginServiceStatusPill } from '@/components/common/SiteHeader';

export function AuthPageHeader() {
  return <SiteHeader onUnknownStatus="announce" />;
}
