'use client';

import * as React from 'react';
import { AnimatePresence, motion, type HTMLMotionProps, type Variants } from 'framer-motion';
import {
  chooseSide,
  clampShift,
  maxHeightFor,
  readViewport,
  type SideRequest,
  type SurfaceRect,
} from '@/lib/floating-panel';
import { cn } from '@/lib/utils';

/**
 * One motion for every dropdown panel on the platform, in both directions.
 *
 * Enter and exit share the same curve and distance, so a panel opens and closes
 * the same way wherever it appears. The exit is the enter reversed and a little
 * faster, which keeps closing responsive.
 */
export const DROPDOWN_EASE = [0.16, 1, 0.3, 1] as const;

export const dropdownPanelVariants: Variants = {
  hidden: { opacity: 0, y: -6, scale: 0.97 },
  visible: {
    opacity: 1,
    y: 0,
    scale: 1,
    transition: { duration: 0.22, ease: DROPDOWN_EASE },
  },
  exit: {
    opacity: 0,
    y: -6,
    scale: 0.97,
    transition: { duration: 0.16, ease: DROPDOWN_EASE },
  },
};

/**
 * Reduced motion keeps the fade and drops the movement. Framer Motion runs in
 * JavaScript, so the global CSS rule in `globals.css` does not reach it. This
 * variant set is what replaces it.
 */
const reducedDropdownPanelVariants: Variants = {
  hidden: { opacity: 0 },
  visible: { opacity: 1, transition: { duration: 0.01 } },
  exit: { opacity: 0, transition: { duration: 0.01 } },
};

/**
 * True when motion should be reduced. It follows the project's own `data-motion`
 * setting first (`reduced` / `full`), and falls back to the OS preference when the
 * setting is `system`. Same source of truth as the rest of the app.
 */
function useReducedDropdownMotion(): boolean {
  const [reduced, setReduced] = React.useState(false);

  React.useEffect(() => {
    const root = document.documentElement;
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');

    const compute = () => {
      const setting = root.getAttribute('data-motion');
      setReduced(setting === 'reduced' || (setting !== 'full' && media.matches));
    };

    compute();
    const observer = new MutationObserver(compute);
    observer.observe(root, { attributes: true, attributeFilter: ['data-motion'] });
    media.addEventListener?.('change', compute);

    return () => {
      observer.disconnect();
      media.removeEventListener?.('change', compute);
    };
  }, []);

  return reduced;
}

/**
 * The bounds EVERY dropdown shares, whatever it contains.
 *
 * A panel is opened by CSS, which knows where its trigger is and nothing about where the
 * SCREEN ends — so a long list ran off the bottom on a phone and a wide menu ran off the
 * side (device report, 360-392px). These classes are the floor: a panel can never be taller
 * than a sensible menu or wider than the viewport, and what does not fit scrolls. Callers may
 * still override either — `tailwind-merge` keeps the last class, and the measured cap below
 * is applied inline, so a panel that has less room gets the real number.
 */
const VIEWPORT_SAFE =
  'max-h-[min(28rem,calc(100dvh-2rem))] max-w-[calc(100vw-1rem)] overflow-y-auto overscroll-contain';

export interface DropdownPanelProps extends Omit<HTMLMotionProps<'div'>, 'ref'> {
  /** Whether the panel is shown. Exit animates before the node is removed. */
  open: boolean;
}

/**
 * Animated container for any dropdown or popover panel.
 *
 * Use it in place of `{open && <div className="...">}`. It keeps the node mounted
 * until the exit animation finishes, so closing animates too. `style` is merged, so
 * a caller's inline styles are kept alongside the shared transform origin.
 */
export const DropdownPanel = React.forwardRef<HTMLDivElement, DropdownPanelProps>(
  ({ open, className, style, children, ...props }, ref) => {
    const reduced = useReducedDropdownMotion();
    const panel = React.useRef<HTMLDivElement | null>(null);
    /** Which side the panel ended up on, and how tall that side allows it to be. */
    const [fit, setFit] = React.useState<{ above: boolean; maxHeight: number | null }>({
      above: false,
      maxHeight: null,
    });

    const assignRef = React.useCallback(
      (node: HTMLDivElement | null) => {
        panel.current = node;
        if (typeof ref === 'function') ref(node);
        else if (ref) ref.current = node;
      },
      [ref]
    );

    /**
     * Keep the OPEN panel inside the viewport.
     *
     * Runs once per open — and again after a flip, because the flip changes the geometry it
     * measured. Three things happen here, in this order:
     *
     *  1. FLIP. `chooseSide` reads the anchor's real rectangle, so a panel hanging off a
     *     control near the bottom of the screen (a sticky action bar, the last row of a table)
     *     opens ABOVE it instead of off the edge. This is the fix for the reported defect.
     *  2. CAP. The chosen side's real room becomes the panel's `max-height`, so an over-long
     *     menu scrolls inside the space it has instead of running past the edge.
     *  3. NUDGE. Whatever CSS did horizontally, the panel's own rectangle is compared with the
     *     viewport and shifted back with `translate` — which is direction-agnostic and is why
     *     an RTL `end-0` panel can no longer hang over the side edge.
     *
     * Skipped in three cases on purpose: a closed panel, a panel the browser has not laid out
     * (jsdom reports a 0×0 rect — CSS then has the last word), and a `fixed` panel, because the
     * mobile sheets (`CoreDateChip`, the global search field) are pinned to the viewport by
     * design and are already inside it.
     */
    React.useLayoutEffect(() => {
      const el = panel.current;
      if (!open || !el) {
        setFit((prev) =>
          prev.above || prev.maxHeight !== null ? { above: false, maxHeight: null } : prev
        );
        return;
      }

      const rect = el.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return;
      if (window.getComputedStyle(el).position === 'fixed') return;

      const anchorEl = el.offsetParent as HTMLElement | null;
      const anchorRect = (anchorEl?.getBoundingClientRect() ?? rect) as SurfaceRect;
      // Respect the side CSS already chose. A panel the caller deliberately opens ABOVE its
      // trigger (`bottom-full`, e.g. the desktop date chip) must not be measured against the
      // room below it — that would cap it to the wrong side of the screen.
      const declaredAbove = rect.bottom <= anchorRect.top + 1;
      const request: SideRequest = {
        // The positioned wrapper IS the trigger's container at every call site, so its rect is
        // the anchor. Without one there is nothing to flip against — only the nudge applies.
        anchor: anchorRect,
        panelHeight: rect.height,
        viewport: readViewport(),
        ...(declaredAbove ? { prefer: 'above' as const } : {}),
      };
      const above = chooseSide(request) === 'above';
      const room = anchorEl ? Math.round(maxHeightFor(above ? 'above' : 'below', request)) : 0;

      setFit((prev) =>
        prev.above === above && prev.maxHeight === (room > 0 ? room : null)
          ? prev
          : { above, maxHeight: room > 0 ? room : null }
      );

      const shift = Math.round(clampShift(rect, request.viewport.width));
      el.style.translate = shift === 0 ? '' : `${shift}px 0`;
      // The cap is only usable if the panel can scroll: most call sites keep `overflow-hidden`
      // (for their rounded corners), and `tailwind-merge` would drop a `overflow-y-auto` class
      // in favour of it. Inline wins over both, and paints identically.
      el.style.overflowY = room > 0 ? 'auto' : '';
    }, [open, fit.above]);

    return (
      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            ref={assignRef}
            key="dropdown-panel"
            variants={reduced ? reducedDropdownPanelVariants : dropdownPanelVariants}
            initial="hidden"
            animate="visible"
            exit="exit"
            style={{
              transformOrigin: fit.above ? 'bottom' : 'top',
              maxHeight: fit.maxHeight ?? undefined,
              ...style,
            }}
            className={cn(
              VIEWPORT_SAFE,
              className,
              // `mt-0 mb-2` is not cosmetic: the caller's `mt-2` would otherwise survive the
              // flip (a different Tailwind group) and pull the panel back onto its trigger.
              fit.above && 'top-auto bottom-full mt-0 mb-2'
            )}
            {...props}
          >
            {children}
          </motion.div>
        )}
      </AnimatePresence>
    );
  }
);
DropdownPanel.displayName = 'DropdownPanel';
