'use client';

import * as React from 'react';
import { createPortal } from 'react-dom';

import {
  PANEL_EDGE,
  PANEL_GAP,
  estimateTooltipSize,
  placeTooltip,
  readViewport,
  type SurfaceRect,
} from '@/lib/floating-panel';

const SHOW_DELAY_MS = 350;
const HIDE_DELAY_MS = 80;
const OFFSET = PANEL_GAP;
const EDGE = PANEL_EDGE;

/** Widest the bubble may be (the CSS caps it to the screen as well, see `globals.css`). */
const MAX_BUBBLE_WIDTH = 280;

/**
 * How long after a navigation key a focus change still counts as KEYBOARD focus.
 *
 * The key and the focus it causes land in the same tick in every engine, so this only has
 * to absorb a slow frame — not a real delay. Keeping it short is what makes the rule
 * useful: a control that receives focus by script, seconds after any key, must stay quiet.
 */
const KEY_FOCUS_WINDOW_MS = 1000;

/** Keys that move focus between controls; a tip may follow the focus these produce. */
const NAV_KEYS = new Set(['Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End']);

interface TipTarget {
  el: HTMLElement;
  text: string;
  /**
   * Press-and-hold delay in ms; `0` means the classic hover/focus affordance.
   *
   * A positive value makes the tip HOLD-ONLY: it never opens on hover, on focus or on
   * a tap — only while the pointer stays down for that long. That is what a text field
   * needs: it keeps focus for the whole typing session, so the ordinary tip parked its
   * label over the panel the field had just opened.
   */
  holdMs: number;
}

/** A bubble that is on screen, with the placement it was given. */
interface TipBubble {
  text: string;
  /** The control's rect when the bubble opened; every number below is derived from it. */
  anchor: SurfaceRect;
  x: number;
  y: number;
  below: boolean;
  maxWidth: number;
  /** `false` only for the one frame the browser has not measured yet. */
  measured: boolean;
}

/** Input types that keep focus and carry a placeholder of their own. */
const TEXT_ENTRY_TYPES = new Set([
  'text',
  'search',
  'email',
  'tel',
  'url',
  'password',
  'number',
  'date',
]);

/**
 * True for a focusable text entry (`input`/`textarea` of a text-like type).
 *
 * These are not icon-only affordances, so the bubble must not follow their focus: on a
 * phone the tap that opens a search field also focuses it, and the label then sat over
 * the field's own panel for as long as the user typed (device report, 392px viewport).
 * A text entry can still ask for a hint — with `data-tip-hold`, and then its accessible
 * name remains the single source of the text, so name and hint cannot drift apart.
 */
function isTextEntry(el: HTMLElement): boolean {
  if (el instanceof HTMLTextAreaElement) return true;
  if (!(el instanceof HTMLInputElement)) return false;
  return TEXT_ENTRY_TYPES.has(el.type);
}

/** `data-tip-hold="1200"` asks for a press-and-hold hint instead of a hover tip. */
function holdDelay(el: HTMLElement): number {
  const raw = el.getAttribute('data-tip-hold')?.trim();
  if (!raw) return 0;
  const ms = Number(raw);
  return Number.isFinite(ms) && ms > 0 ? ms : 0;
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
 *
 * FOUR EXCEPTIONS, every one of them about what may OPEN a tip. A focusable text entry never bubbles
 * its label (see `isTextEntry`) because focus there is permanent; any control can ask for
 * a PRESS-AND-HOLD hint instead of a hover tip with `data-tip-hold` ("<ms>") — nothing on
 * tap or focus, the label only while the press is held (the global search field uses this,
 * so opening it no longer paints "جست‌وجوی سراسری" over the panel it just opened); and
 * focus alone opens a tip only when a navigation KEY moved it, so a control that has focus
 * handed back to it by script — the hamburger when the mobile drawer closes — stays quiet
 * instead of parking its own label over the page; and a hover counts only when the pointer is
 * a MOUSE, because a finger or a pen fires `pointerover` and then never fires `pointerout`,
 * which is what left an icon's label stuck over its own surface on a phone. Every exception
 * removes a bubble that nothing could take down again.
 */
function findTipTarget(node: Element | null): TipTarget | null {
  const el = node?.closest?.<HTMLElement>(
    '[data-tip], button[aria-label], [role="button"][aria-label], a[aria-label], select[aria-label], input[aria-label]'
  );
  if (!el || el.hasAttribute('data-tip-off')) return null;

  const holdMs = holdDelay(el);
  const explicit = el.getAttribute('data-tip')?.trim();
  if (explicit) return { el, text: explicit, holdMs };

  // A native `title` already produces a browser tooltip — don't double up.
  if (el.hasAttribute('title')) return null;
  const label = el.getAttribute('aria-label')?.trim();
  if (!label) return null;
  // A control whose visible text already says what it does needs no tooltip;
  // the tooltip exists for ICON-ONLY affordances.
  if (el.textContent?.trim()) return null;
  // Neither does a text field, unless it asked for the HOLD variant: focus there is
  // permanent, not a hover state (see `isTextEntry`).
  if (isTextEntry(el) && holdMs === 0) return null;
  return { el, text: label, holdMs };
}

export function GlobalTooltip() {
  const [tip, setTip] = React.useState<TipBubble | null>(null);
  /** The bubble node itself — its measured size is the only honest input to placement. */
  const bubble = React.useRef<HTMLDivElement | null>(null);
  const showTimer = React.useRef<number | null>(null);
  const hideTimer = React.useRef<number | null>(null);
  const current = React.useRef<TipTarget | null>(null);
  /** When a navigation key last ran — the only focus changes a tip may follow. */
  const lastKeyNav = React.useRef(0);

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

  /**
   * Opens the bubble for `target`.
   *
   * `measured` false is the first pass: it places the bubble with the ESTIMATED size, so the
   * very first frame is already on screen and already inside the viewport. The measure pass
   * below then replaces those numbers with the real ones before the browser paints.
   *
   * The placement itself is `placeTooltip` — the same arithmetic the dropdown panels use — so
   * a control at the bottom edge of the screen (the composer's sticky action bar) gets its
   * bubble ABOVE it instead of a bubble clipped in half by the viewport, and a control at
   * either side edge gets a bubble nudged back inside the screen (device report).
   */
  const show = React.useCallback((target: TipTarget, measured: boolean) => {
    const anchor: SurfaceRect = target.el.getBoundingClientRect();
    const viewport = readViewport();
    const el = measured ? bubble.current : null;
    const size =
      el && el.offsetWidth > 0
        ? { width: el.offsetWidth, height: el.offsetHeight }
        : estimateTooltipSize(target.text, MAX_BUBBLE_WIDTH);
    const placement = placeTooltip({ anchor, size, viewport, gap: OFFSET, edge: EDGE });

    setTip({ text: target.text, anchor, ...placement, measured: measured || !el });
  }, []);

  /**
   * The measure pass, run before paint.
   *
   * Skipped under jsdom (zero sizes), where the estimate is all there is — which is why every
   * `offsetWidth` check above falls back instead of dividing by it.
   */
  React.useLayoutEffect(() => {
    if (!tip || tip.measured) return;
    const target = current.current;
    if (target) show(target, true);
  }, [tip, show]);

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
      // A hold tip waits for its own delay; every other tip uses the hover delay.
      showTimer.current = window.setTimeout(() => {
        if (current.current === target) show(target, false);
      }, target.holdMs || SHOW_DELAY_MS);
    },
    [show]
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
      /**
       * A HOVER is a mouse.
       *
       * A finger — and a pen nib — fires `pointerover` too, but unlike a mouse it never fires
       * `pointerout`: the control stays "hovered" for the rest of the tap, so the bubble that
       * arrived 350ms later had nothing to dismiss it. On the phone that left an icon's own
       * label parked over the surface it belonged to, and over the sticky action bar it hung
       * off the bottom of the screen (device report). These pointers get the hold hint
       * (`data-tip-hold`) or keyboard focus instead — never a stuck hover bubble.
       */
      const pointerType = (event as PointerEvent).pointerType;
      if (pointerType === 'touch' || pointerType === 'pen') return;

      const target = findTipTarget(event.target as Element);
      if (!target) return;
      // A hold tip must not open from hover: on touch a tap fires `pointerover` first,
      // and showing it there is exactly the immediate bubble this variant prevents.
      if (target.holdMs > 0) return;
      if (current.current?.el === target.el && tip) return;
      arm(target);
    };
    const onOut = (event: Event) => {
      if (!current.current) return;
      const related = (event as PointerEvent).relatedTarget as Element | null;
      if (related && current.current.el.contains(related)) return;
      disarm();
    };
    // The press IS the trigger for a hold tip, so it is armed here rather than
    // disarmed: the bubble appears only if the pointer is still down `holdMs` later.
    const onDown = (event: Event) => {
      const target = findTipTarget(event.target as Element);
      if (target && target.holdMs > 0) {
        arm(target);
        return;
      }
      disarm();
    };
    const onUp = () => disarm();
    const onFocusIn = (event: Event) => {
      const target = findTipTarget(event.target as Element);
      // Focus — including the focus a tap on a field produces — never reveals a hold
      // tip; only the press itself does.
      if (!target || target.holdMs > 0) {
        disarm();
        return;
      }
      /*
       * A tip follows focus ONLY when a key moved it.
       *
       * Focus handed to a control by script arrives with no key behind it, and the bubble
       * then had nothing to end it: the mobile drawer restores focus to the hamburger when
       * it closes (`CoreShell`), so "نمایش منو" painted itself over the page every single
       * time the sidebar was dismissed and stayed there until the next tap (device report).
       * Dialog close buttons and `CoreDateChip`'s trigger have the same restore pattern, so
       * the rule lives here rather than in each caller. Keyboard users are unaffected —
       * Tab runs immediately before the focus it causes — and hover tips never went through
       * this path at all.
       */
      if (Date.now() - lastKeyNav.current > KEY_FOCUS_WINDOW_MS) {
        disarm();
        return;
      }
      arm(target);
    };
    const onFocusOut = () => disarm();
    const onKey = (event: KeyboardEvent) => {
      if (NAV_KEYS.has(event.key)) lastKeyNav.current = Date.now();
      if (event.key === 'Escape') disarm();
    };
    const onScroll = () => disarm();

    document.addEventListener('pointerover', onOver, true);
    document.addEventListener('pointerout', onOut, true);
    document.addEventListener('pointerdown', onDown, true);
    // A hold tip belongs to the press: releasing the finger or the button hides it.
    document.addEventListener('pointerup', onUp, true);
    document.addEventListener('pointercancel', onUp, true);
    document.addEventListener('focusin', onFocusIn, true);
    document.addEventListener('focusout', onFocusOut, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('scroll', onScroll, true);

    return () => {
      document.removeEventListener('pointerover', onOver, true);
      document.removeEventListener('pointerout', onOut, true);
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('pointerup', onUp, true);
      document.removeEventListener('pointercancel', onUp, true);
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
      ref={bubble}
      role="tooltip"
      className="app-tooltip"
      // `x`/`y` come from `placeTooltip`, which already clamped the bubble inside the
      // viewport on both axes; `maxWidth` is the same rule, so a long label ellipsizes
      // instead of widening the bubble past the screen edge.
      style={{ left: tip.x, top: tip.y, maxWidth: tip.maxWidth }}
      data-below={tip.below || undefined}
    >
      {tip.text}
    </div>,
    document.body
  );
}
