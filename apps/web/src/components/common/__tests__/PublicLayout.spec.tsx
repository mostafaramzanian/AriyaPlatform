import { render, screen } from '@testing-library/react';

import { PublicLayout } from '../PublicLayout';

/**
 * THE SHELL EVERY PUBLIC PAGE IS DRAWN ON.
 *
 * Three claims, and each one is a way the dark redesign can half-happen:
 *
 *  1. the SKIN is on the wrapper (so a page cannot forget it, and cannot opt out by accident);
 *  2. the ATMOSPHERE is the sign-in page's and is decoration only — `aria-hidden`, behind the ink,
 *     and clipped by its own wrapper rather than by `overflow-x: hidden` on the page;
 *  3. the LANDMARKS are one header, one main, one footer, in that order — the skip link in the root
 *     layout jumps to `#content`, and a page with two `main`s makes that jump arbitrary.
 */
jest.mock('@/components/common/Header', () => ({
  Header: () => <header data-testid="shell-header" />,
}));
jest.mock('@/components/common/Footer', () => ({
  Footer: () => <footer data-testid="shell-footer" />,
}));

describe('PublicLayout', () => {
  it('carries the obsidian scope, so no page has to opt in', () => {
    const { container } = render(
      <PublicLayout>
        <p>content</p>
      </PublicLayout>
    );

    const shell = container.firstElementChild as HTMLElement;
    expect(shell.className).toContain('site-obsidian');
    expect(shell.className).toContain('bg-obsidian-base');
    expect(shell.className).toContain('min-h-screen');
  });

  it('paints the sign-in page\u2019s atmosphere behind the content, hidden from assistive tech', () => {
    const { container } = render(
      <PublicLayout>
        <p>content</p>
      </PublicLayout>
    );

    const atmosphere = container.querySelector('[aria-hidden="true"]');
    expect(atmosphere).not.toBeNull();
    expect(atmosphere?.className).toContain('pointer-events-none');
    // Clipping the decoration is what keeps the page from scrolling sideways; clipping the PAGE
    // would turn it into a scroll container and break the sticky header.
    expect(atmosphere?.className).toContain('overflow-hidden');

    // The sign-in rules, reused rather than redrawn: this is why `/` and `/login` look related.
    expect(atmosphere?.querySelector('.login-grid-pattern')).not.toBeNull();
    expect(atmosphere?.querySelector('.login-ambient-glow')).not.toBeNull();
    expect(atmosphere?.querySelector('.login-orb-1')).not.toBeNull();
    expect(atmosphere?.querySelector('.login-orb-2')).not.toBeNull();
  });

  it('puts the route between one header and one footer, inside one main', () => {
    const { container } = render(
      <PublicLayout>
        <p>content</p>
      </PublicLayout>
    );

    const shell = container.firstElementChild as HTMLElement;
    expect(Array.from(shell.children).map((child) => child.tagName)).toEqual([
      'DIV', // the atmosphere
      'HEADER',
      'MAIN',
      'FOOTER',
    ]);
    expect(screen.getByTestId('shell-header')).toBeInTheDocument();
    expect(screen.getByTestId('shell-footer')).toBeInTheDocument();
    expect(screen.getAllByRole('main')).toHaveLength(1);
    expect(screen.getByText('content').closest('main')).not.toBeNull();
  });
});
