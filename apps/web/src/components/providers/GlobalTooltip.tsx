'use client';

import * as React from 'react';
import { createPortal } from 'react-dom';

const SHOW_DELAY_MS = 350;
const HIDE_DELAY_MS = 80;
const OFFSET = 8;
const EDGE = 8;

interface TipTarget {
  el: HTMLElement;
  text: string;
}

/**
 * Platform-wide icon tooltip.
 *
 * Icon-only controls already carry an `aria-label` for screen readers — this
 * component renders that SAME label as a styled floating tooltip on hover and
 * keyboard focus, so the accessible name and the visual hint can never drift
 * apart. Any element can opt in (or override the text) with `data-tip`, and
 * any labelled control can opt OUT with `data-tip-off`. Native `title` is left
 * untouched wherever it exists — the tooltip only fills the gap.
 *
 * The listener is delegated at document level, so every current AND future
 * icon button in every module gets the behaviour without local wiring.
 */
function findTipTarget(node: Element | null): TipTarget | null {
  const el = node?.closest?.<HTMLElement>('[data-tip], button[aria-label], [role="button"][aria-label], a[aria-label], select[aria-label], input[aria-label]');
  if (!el || el.hasAttribute('data-tip-off')) return null;

  const explicit = el.getAttribute('data-tip')?.trim();
  if (explicit) return { el, text: explicit };

  // A native `title` already produces a browser tooltip — don't double up.
  if (el.hasAttribute('title')) return null;
  const label = el.getAttribute('aria-label')?.trim();
  if (!label) return null;
  // A control whose visible text already says what it does needs no tooltip;
  // the tooltip exists for ICON-ONLY affordances.
  if (el.textContent?.trim()) return null;
  return { el, text: label };
}

export function GlobalTooltip() {
  const [tip, setTip] = React.useState<{ text: string; x: number; y: number; below: boolean } | null>(null);
  const showTimer = React.useRef<number | null>(null);
  const hideTimer = React.useRef<number | null>(null);
  const current = React.useRef<TipTarget | null>(null);

  const clearShow = () => {
    if (showTimer.current !== null) {
      window.clearTimeout(showTimer.current);
      showTimer.current = null;
    }
  };
  const clearHide = () => {
    if (hideTimer.current !== null) {
      window.clearTimeout(hideTimer.current);
      hideTimer.current = null;
    }
  };

  const place = React.useCallback((target: TipTarget) => {
    const rect = target.el.getBoundingClientRect();
    const text = target.text;
    // Estimate the bubble width (≈7px per Persian glyph + padding) so it can be
    // clamped inside the viewport on both edges.
    const estimated = Math.min(Math.max(text.length * 7 + 20, 40), 280);
    let x = rect.left + rect.width / 2 - estimated / 2;
    x = Math.max(EDGE, Math.min(x, window.innerWidth - estimated - EDGE));
    const below = rect.bottom + 34 < window.innerHeight;
    const y = below ? rect.bottom + OFFSET : Math.max(EDGE, rect.top - OFFSET - 30);
    setTip({ text, x, y, below });
  }, []);

  const arm = React.useCallback(
    (target: TipTarget | null) => {
      clearShow();
      clearHide();
      if (!target) {
        current.current = null;
        setTip(null);
        return;
      }
      current.current = target;
      showTimer.current = window.setTimeout(() => {
        if (current.current === target) place(target);
      }, SHOW_DELAY_MS);
    },
    [place],
  );

  const disarm = React.useCallback(() => {
    clearShow();
    clearHide();
    hideTimer.current = window.setTimeout(() => {
      current.current = null;
      setTip(null);
    }, HIDE_DELAY_MS);
  }, []);

  React.useEffect(() => {
    const onOver = (event: Event) => {
      const target = findTipTarget(event.target as Element);
      if (!target) return;
      if (current.current?.el === target.el && tip) return;
      arm(target);
    };
    const onOut = (event: Event) => {
      if (!current.current) return;
      const related = (event as PointerEvent).relatedTarget as Element | null;
      if (related && current.current.el.contains(related)) return;
      disarm();
    };
    const onDown = () => disarm();
    const onFocusIn = (event: Event) => arm(findTipTarget(event.target as Element));
    const onFocusOut = () => disarm();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') disarm();
    };
    const onScroll = () => disarm();

    document.addEventListener('pointerover', onOver, true);
    document.addEventListener('pointerout', onOut, true);
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('focusin', onFocusIn, true);
    document.addEventListener('focusout', onFocusOut, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('scroll', onScroll, true);

    return () => {
      document.removeEventListener('pointerover', onOver, true);
      document.removeEventListener('pointerout', onOut, true);
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('focusin', onFocusIn, true);
      document.removeEventListener('focusout', onFocusOut, true);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('scroll', onScroll, true);
      clearShow();
      clearHide();
    };
  }, [arm, disarm, tip]);

  if (!tip || typeof document === 'undefined') return null;

  return createPortal(
    <div
      role="tooltip"
      className="app-tooltip"
      style={{ left: tip.x, top: tip.y }}
      data-below={tip.below || undefined}
    >
      {tip.text}
    </div>,
    document.body,
  );
}
