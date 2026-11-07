import { render, screen } from '@testing-library/react';
import { CoreForbidden } from '../../core/CoreStates';
import { AriaLogo } from '../AriaLogo';
import { ARIA_BRAND, ARIA_MARK_VIEWBOX } from '../aria-mark';

/**
 * The brand contract, as a test.
 *
 * A rebrand is the one change where the source can be right everywhere and the
 * product still wrong: the mark is drawn, the words are typed, and the metadata is
 * generated, so the three can disagree without any of them failing to compile. This
 * spec pins the things that are invisible to a type-checker —
 *
 *  - the WORDING, including the zero-width non-joiner in `کسب‌وکار`, which renders
 *    identically to a plain space in review and wrongly on screen;
 *  - the ABSENCE of the previous identity, which otherwise survives in one string
 *    nobody thought to grep;
 *  - the `surface` mechanism: the navy sidebar rail and the letterhead do not follow
 *    the theme, so a mark that only knows about tokens is invisible on one of them;
 *  - the per-instance gradient ids, because two lockups on one page would otherwise
 *    share `#a` and the second mark would borrow the first one's gradient.
 *
 * FALSIFICATION. The wording cases fail if the descriptor drifts or loses its ZWNJ,
 * the surface cases fail if an override stops being applied, and the id case fails if
 * `useId` is replaced by a constant — each is a real defect this component has.
 */

const ZWNJ = '\u200c';
const FORBIDDEN = [
  'آریا سیستم',
  'پلتفرم هوش سازمانی',
  'سامانه هوش سازمانی',
  'Aria System',
  'Organizational Intelligence',
];

describe('Aria brand identity', () => {
  describe('the wording', () => {
    it('names the product and the category it belongs to', () => {
      expect(ARIA_BRAND.nameFa).toBe('آریا');
      expect(ARIA_BRAND.nameEn).toBe('Aria');
      expect(ARIA_BRAND.descriptorEn).toBe('Business Platform');
      expect(ARIA_BRAND.descriptorFa).toBe(`پلتفرم یکپارچه کسب${ZWNJ}وکار`);
    });

    it('writes the descriptor with a non-joiner rather than a space', () => {
      expect(ARIA_BRAND.descriptorFa).toContain(`کسب${ZWNJ}وکار`);
      // Adjacent letters and a plain space are both wrong renderings of the same word.
      expect(ARIA_BRAND.descriptorFa).not.toMatch(/کسب[\s\u200b]*وکار/);
      // A length pin, so a dropped or doubled character fails here rather than in a review.
      expect(Array.from(ARIA_BRAND.descriptorFa)).toHaveLength(23);
    });

    it('carries no trace of the previous identity', () => {
      const wording = Object.values(ARIA_BRAND).join(' ');
      for (const old of FORBIDDEN) expect(wording).not.toContain(old);
    });
  });

  describe('the lockup', () => {
    it('renders the wordmark and the descriptor as real text, and draws the mark', () => {
      const { container } = render(<AriaLogo variant="persian" />);
      expect(screen.getByText(ARIA_BRAND.nameFa)).toBeInTheDocument();
      expect(screen.getByText(ARIA_BRAND.descriptorFa)).toBeInTheDocument();
      // Text, not outlines: an outlined wordmark is unselectable and unreadable to a
      // screen reader, which is what the previous hand-made assets were.
      expect(container.querySelector('svg')?.getAttribute('viewBox')).toBe(ARIA_MARK_VIEWBOX);
    });

    it('hides the mark when the wordmark beside it already says the name', () => {
      const { container } = render(<AriaLogo variant="persian" />);
      const svg = container.querySelector('svg');
      expect(svg?.getAttribute('aria-hidden')).toBe('true');
      expect(svg?.getAttribute('role')).toBeNull();
    });

    it('labels the mark when it stands alone', () => {
      render(<AriaLogo variant="symbol" />);
      expect(screen.getByRole('img', { name: ARIA_BRAND.nameFa })).toBeInTheDocument();
    });

    it('drops the descriptor on request, for tight vertical space', () => {
      render(<AriaLogo variant="persian" withDescriptor={false} />);
      expect(screen.queryByText(ARIA_BRAND.descriptorFa)).toBeNull();
    });

    it('pins the ink steps for the two surfaces that do not follow the theme', () => {
      const surfaceClass = (surface?: 'theme' | 'light' | 'dark') =>
        render(<AriaLogo variant="symbol" {...(surface ? { surface } : {})} />)
          .container.querySelector('svg')
          ?.getAttribute('class') ?? '';

      expect(surfaceClass('dark')).toContain('aria-mark--dark');
      expect(surfaceClass('light')).toContain('aria-mark--light');
      // `theme` reads the tokens and applies no override at all.
      expect(surfaceClass()).not.toContain('aria-mark--');
    });

    it('gives every instance its own gradient ids', () => {
      const ids = [
        render(<AriaLogo variant="symbol" />),
        render(<AriaLogo variant="symbol" />),
      ].flatMap(({ container }) =>
        Array.from(container.querySelectorAll('linearGradient, radialGradient')).map(
          (node) => node.id
        )
      );
      expect(ids).toHaveLength(6); // three gradients per mark
      expect(new Set(ids).size).toBe(ids.length);
    });
  });

  describe('one surface that had its own copy of the old name', () => {
    it('names the product in the 403 state footer', () => {
      const { container } = render(<CoreForbidden />);
      // The footer said «سامانه هوش سازمانی آریا» — a literal, not a token, so it would
      // have survived the rest of the rebrand untouched. Asserting the ABSENCE is the
      // point of the case; asserting the presence proves the replacement renders.
      expect(container.textContent).not.toContain('سامانه هوش سازمانی');
      expect(container.textContent).toContain(`${ARIA_BRAND.descriptorFa} ${ARIA_BRAND.nameFa}`);
    });
  });
});
