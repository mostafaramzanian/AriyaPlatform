import { render, screen, waitFor, within } from '@testing-library/react';

import { ARIA_BRAND } from '@/components/brand/aria-mark';

import { AuthPageFooter } from '../AuthPageFooter';

/**
 * THE SIGN-IN PAGE'S FOOTER, which is now the public site's footer on the obsidian skin.
 *
 * Three claims:
 *
 *  1. IT IS A REAL FOOTER. Three labelled columns, each link reaching a real route — the same
 *     assertion the header carries, because the flat `href="#"` links this redesign replaces were the
 *     defect, not the styling. The social icons must be NAMED, since an icon alone is not a link name.
 *  2. THE IDENTITY IS THE CURRENT ONE. The legal line named the product with the retired descriptor
 *     — a literal, in a file whose every other claim had been moved onto the platform's own data.
 *     `brand-identity.spec.tsx` lists that wording as retired, and this case is the one that would
 *     have caught it here: asserting the ABSENCE is the point, because a rebrand leaves exactly this
 *     kind of string behind, in a sentence nobody re-reads.
 *  3. NO PLATFORM-STATUS STRIP, AND NO SERVER READ AT ALL. The strip that carried the suite version
 *     and the region dot was deleted at the operator's request (2026-10-31): the header states the
 *     platform's status live, and the footer's copy was only a second rendering of one fact. These
 *     cases render the footer with NO `LoginSurfaceProvider` and no fetch mock at all — if the footer
 *     ever reaches for the login surface again, they fail rather than quietly rendering a stale or
 *     invented claim.
 *
 * FALSIFICATION. The column cases fail if a destination drifts to `#` or an href is dropped; the
 * identity cases fail if the legal line stops reading `ARIA_BRAND` or the year stops being Jalali;
 * the deletion cases fail the moment a version line, a pulsing dot or a surface import comes back.
 */
/*
 * NO PROVIDER AND NO FETCH MOCK, ON PURPOSE. The footer has read no server data since the
 * platform-status strip was deleted (operator, 2026-10-31), and this file proves it: if a surface
 * read ever creeps back in, every case below starts failing instead of quietly rendering a claim
 * nobody measured.
 */
function renderFooter() {
  return render(<AuthPageFooter />);
}

describe('AuthPageFooter', () => {
  describe('the columns', () => {
    it('carries the public site\u2019s three columns, every link to a real route \u2014 never "#"', () => {
      const { container } = renderFooter();
      const footer = container.querySelector('footer') as HTMLElement;

      for (const heading of ['محصول', 'فناوری', 'شرکت']) {
        const column = screen.getByRole('navigation', { name: `ناوبری ${heading}` });
        expect(within(column).getByRole('heading', { name: heading })).toBeInTheDocument();
      }

      const hrefs = within(footer)
        .getAllByRole('link')
        .map((link) => link.getAttribute('href'));

      expect(hrefs).not.toContain('#');
      expect(hrefs).toEqual(
        expect.arrayContaining([
          '/',
          '/product',
          '/ai-platform',
          '/ai-agents',
          '/architecture',
          '/integrations',
          '/resources',
          '/about',
          '/contact',
          '/request-demo',
        ])
      );
    });

    it('names the two social profiles instead of leaving two bare icons', () => {
      renderFooter();

      // An icon with no accessible name is a link a screen reader announces as "link".
      expect(screen.getByRole('link', { name: 'لینکدین' })).toHaveAttribute(
        'href',
        'https://linkedin.com'
      );
      expect(screen.getByRole('link', { name: 'گیت\u200cهاب' })).toHaveAttribute(
        'href',
        'https://github.com'
      );
    });
  });

  describe('the identity it states', () => {
    it('names the platform with the current descriptor, never the retired one', async () => {
      const { container } = renderFooter();

      // The lockup is the header's lockup: mark, wordmark, descriptor — and it links home.
      const brand = screen.getByRole('link', { name: /آریا/ });
      expect(brand).toHaveAttribute('href', '/');
      expect(brand.querySelector('svg')).not.toBeNull();
      await waitFor(() => expect(brand).toHaveTextContent(ARIA_BRAND.nameFa));
      expect(brand).toHaveTextContent(ARIA_BRAND.descriptorFa);

      // The retired wording, in the exact form the rebrand forbids.
      expect(container.textContent).not.toContain('پلتفرم هوش سازمانی');
      expect(container.textContent).not.toContain('سامانه هوش سازمانی');
      expect(container.textContent).not.toContain('آریا سیستم');
    });

    it('writes the descriptor with a non-joiner, not a space', async () => {
      const { container } = renderFooter();

      // Renders identically to a plain space in review and wrongly on screen, so it is pinned with a
      // pattern rather than left to the eye. `ARIA_BRAND.descriptorFa` is the single source.
      await waitFor(() => expect(container.textContent).toContain('کسب\u200cوکار'));
      expect(container.textContent).not.toMatch(/کسب[\s\u200b]*وکار/);
    });

    it('dates the copyright with a Jalali year in Persian digits', async () => {
      const { container } = renderFooter();

      // Not the Gregorian year and not ASCII digits: the line ages by itself.
      await waitFor(() => expect(container.textContent).toMatch(/©\s*[۰-۹]{4}/));
    });

    it('keeps its own Persian typography: every join the copy needs is in the file', async () => {
      const { container } = renderFooter();

      /*
       * The joiners are not decoration and not only the brand descriptor's business: these live in
       * THIS file's own strings, and a rewrite that drops them renders «داده\u200cهای» as a bare
       * «دادههای» and «می\u200cکند» as «میکند» — invisible to the type-checker, visible to every
       * Persian reader. The case above covers only `ARIA_BRAND`, so the footer's own words are pinned
       * here: it is how this file regressed once already.
       */
      for (const joined of ['فرایند\u200cها', 'داده\u200cهای', 'باز\u200cبینی', 'می\u200cکند']) {
        await waitFor(() => expect(container.textContent).toContain(joined));
      }

      // And the bare spellings are absent, because that is what dropping a joiner produces.
      expect(container.textContent).not.toMatch(/فرایندها|دادههای|بازبینی|میکند/);

      // Two joins sit inside link labels, where a bare form also breaks what a screen reader reads.
      expect(screen.getByRole('link', { name: 'عامل\u200cها' })).toHaveAttribute(
        'href',
        '/ai-agents'
      );
      expect(screen.getByRole('link', { name: 'گیت\u200cهاب' })).toHaveAttribute(
        'href',
        'https://github.com'
      );
    });
  });

  /*
   * THE STRIP THE OPERATOR DELETED (2026-10-31). It carried the deployed suite version and the
   * region dot above the cloud-region label. Guarding its absence is not ceremony: the header states
   * the platform's status live, so the footer only ever repeated one fact a screen further down, and
   * two renderings of one fact are two facts that can disagree.
   */
  describe('the platform-status strip that is no longer here', () => {
    it('states no suite version, because a footer is the wrong place to claim one', () => {
      const { container } = renderFooter();

      expect(container.querySelector('[data-testid="login-suite-version"]')).toBeNull();
      expect(container.textContent).not.toMatch(/Arya AI Suite v/);
    });

    it('repeats neither the region dot nor the cloud-region label from the header', () => {
      const { container } = renderFooter();

      expect(container.querySelector('[data-testid="login-region-status"]')).toBeNull();
      // The label joins its two halves with a non-joiner, so the pattern spells out the code point.
      expect(container.textContent).not.toMatch(/سرور\u200cهای ابری/);
      expect(container.querySelector('.animate-ping')).toBeNull();
    });
  });
});
