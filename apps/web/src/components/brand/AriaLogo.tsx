'use client';

import * as React from 'react';
import { cn } from '@/lib/utils';
import {
  ARIA_BRAND,
  ARIA_MARK_CHEVRON_PATH,
  ARIA_MARK_FOLD_PATH,
  ARIA_MARK_MODULES,
  ARIA_MARK_ORBIT_PATH,
  ARIA_MARK_SPARKLE_AT,
  ARIA_MARK_SPARKLE_PATH,
  ARIA_MARK_VIEWBOX,
} from './aria-mark';

/**
 * The Aria lockup, for use INSIDE the product.
 *
 * WHY INLINE SVG AND TOKENS, NOT ONE OF THE FILES IN `public/brand`
 * The files there are static: their colours are baked per surface. In the app the
 * same lockup sits on a light header, on a navy sidebar rail, and in dark mode —
 * and it must be correct in all of them. So the ink steps are read from CSS tokens
 * (`--aria-mark-*`, declared in `styles/globals.css`) and the mark is drawn inline.
 * A theme switch re-colours the mark with no JavaScript and no second asset.
 *
 * THE `surface` PROP
 * `theme` follows those tokens, which is right for anything on a themed surface.
 * `dark` and `light` force the light-ink / navy-ink steps for surfaces that do NOT
 * follow the theme, and there are two real ones in this app: the sidebar rail is
 * navy in light mode too (a navy mark on it would be invisible), and the
 * letterhead is white paper even in dark mode (a white mark on it would vanish).
 *
 * WHY `useId`
 * SVG gradient ids are document-global. Two lockups on one page would otherwise
 * share `#a` and the second mark would silently take the first one's gradient. A
 * per-instance id removes the class of bug rather than the instance.
 *
 * The wordmark and descriptor are real text, not outlines: they stay selectable,
 * they are read correctly by a screen reader, and they follow the density and text
 * size preferences the Core shell already exposes.
 */
function AriaMark({
  size,
  surface,
  label,
}: {
  size: number;
  surface: 'theme' | 'light' | 'dark';
  label?: string;
}) {
  const uid = React.useId();
  const aId = `${uid}-a`;
  const oId = `${uid}-o`;
  const gId = `${uid}-g`;

  return (
    <svg
      viewBox={ARIA_MARK_VIEWBOX}
      width={size}
      height={size}
      className={cn('shrink-0', surface !== 'theme' && `aria-mark--${surface}`)}
      {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}
      focusable="false"
    >
      <defs>
        <linearGradient id={aId} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="var(--aria-mark-a-from)" />
          <stop offset="1" stopColor="var(--aria-mark-a-to)" />
        </linearGradient>
        <linearGradient id={oId} x1="0" y1="1" x2="1" y2="0">
          <stop offset="0" stopColor="var(--aria-mark-orbit-from)" />
          <stop offset="0.45" stopColor="var(--aria-mark-orbit-mid)" />
          <stop offset="1" stopColor="var(--aria-mark-orbit-to)" />
        </linearGradient>
        <radialGradient id={gId}>
          <stop offset="0" stopColor="var(--aria-mark-glow)" stopOpacity="0.5" />
          <stop offset="1" stopColor="var(--aria-mark-glow)" stopOpacity="0" />
        </radialGradient>
      </defs>
      <path d={ARIA_MARK_CHEVRON_PATH} fill={`url(#${aId})`} />
      <path
        d={ARIA_MARK_FOLD_PATH}
        fill="var(--aria-mark-fold-color)"
        fillOpacity="var(--aria-mark-fold)"
      />
      {ARIA_MARK_MODULES.map((module) => (
        <rect
          key={`${module.x}-${module.y}`}
          x={module.x}
          y={module.y}
          width={module.size}
          height={module.size}
          rx={module.radius}
          fill="var(--aria-mark-module)"
        />
      ))}
      <path d={ARIA_MARK_ORBIT_PATH} fill={`url(#${oId})`} />
      <circle
        cx={ARIA_MARK_SPARKLE_AT.x}
        cy={ARIA_MARK_SPARKLE_AT.y}
        r={30}
        fill={`url(#${gId})`}
      />
      <path
        d={ARIA_MARK_SPARKLE_PATH}
        transform={`translate(${ARIA_MARK_SPARKLE_AT.x} ${ARIA_MARK_SPARKLE_AT.y})`}
        fill="var(--aria-mark-sparkle)"
      />
    </svg>
  );
}

export interface AriaLogoProps {
  /** `symbol` is the mark alone; the other two add the wordmark (+ descriptor). */
  variant?: 'symbol' | 'latin' | 'persian';
  /** Height of the symbol in px. The wordmark scales from it, so the lockup keeps its proportion. */
  size?: number;
  withDescriptor?: boolean;
  /** The surface the mark sits on; `theme` reads the design tokens. */
  surface?: 'theme' | 'light' | 'dark';
  className?: string;
  wordmarkClassName?: string;
  descriptorClassName?: string;
}

const NAME = { latin: ARIA_BRAND.nameEn, persian: ARIA_BRAND.nameFa } as const;
const DESCRIPTOR = { latin: ARIA_BRAND.descriptorEn, persian: ARIA_BRAND.descriptorFa } as const;

export function AriaLogo({
  variant = 'persian',
  size = 40,
  withDescriptor = true,
  surface = 'theme',
  className,
  wordmarkClassName,
  descriptorClassName,
}: AriaLogoProps) {
  const label =
    variant === 'symbol' ? ARIA_BRAND.nameFa : `${NAME[variant]} — ${DESCRIPTOR[variant]}`;
  const wordSize = Math.max(14, Math.round(size * 0.46));
  const descriptorSize = Math.max(10, Math.round(size * 0.27));

  return (
    <span className={cn('inline-flex items-center gap-3', className)}>
      <AriaMark size={size} surface={surface} label={variant === 'symbol' ? label : undefined} />
      {variant !== 'symbol' && (
        <span className="min-w-0 leading-none">
          <span
            className={cn('block font-bold tracking-tight', wordmarkClassName)}
            style={{ fontSize: wordSize }}
          >
            {NAME[variant]}
          </span>
          {withDescriptor && (
            <span
              className={cn(
                'mt-1 block opacity-70',
                variant === 'latin' && 'uppercase tracking-[0.18em]',
                descriptorClassName
              )}
              style={{ fontSize: descriptorSize }}
            >
              {DESCRIPTOR[variant]}
            </span>
          )}
        </span>
      )}
    </span>
  );
}
