'use client';

import * as React from 'react';

/**
 * THE PLATFORM RULE: every popup surface closes BOTH ways — the Escape key, and a click
 * on the EMPTY area beside it (its backdrop).
 *
 * WHY THIS IS ONE HOOK AND NOT A HANDLER PER SURFACE. Before it, twelve popups carried
 * twelve hand-written dismissal stories and they had already drifted: the Commerce
 * settings drawer and the confirm dialog closed on Escape but not on a backdrop click,
 * the Production BOM item dialog and the HR bulk-import dialog closed on neither, and the
 * signature canvas closed on a backdrop click but not on Escape. A rule that is copied is
 * a rule that drifts; this is the single implementation every surface now uses.
 *
 * THE LAYER STACK. Escape is a `document` event, so a listener per surface would mean ONE
 * keypress closing EVERY open surface — a discard confirmation raised over a settings
 * drawer would take the drawer down with it. `layerStack` keeps registration order and
 * only the TOPMOST open layer reacts, so Escape unwinds exactly one layer per press —
 * the behaviour a user expects from nested popups.
 *
 * `disabled` IS THE CALLER'S CONTRACT, NOT A CONVENIENCE. While a mutation is in flight
 * (`pending`, `isSaving`) neither path may dismiss: a request that has been sent must be
 * allowed to finish or fail on its own, and the surface stays put until it does. The flag
 * and the handler are read through a ref, so flipping `disabled` never re-registers the
 * layer — re-registering would reorder the stack and hand Escape to the wrong surface.
 *
 * THE BACKDROP IS THE EMPTY AREA. `backdropProps.onClick` is spread on the full-screen
 * layer that holds the popup, and it dismisses ONLY when the click's target IS that layer:
 * a click that landed anywhere inside the panel (a field, a button, a scroll area) is
 * never a dismissal, so a mis-click cannot discard what the user typed. A surface whose
 * caller guards unsaved input routes this through its own guard (`onDismiss` is the
 * caller's one exit — `CommerceSettingsGuard.requestGuard` for the Commerce editors).
 */
const layerStack: symbol[] = [];

export interface DismissableOverlayOptions {
  /** Whether the surface is on screen. The Escape listener exists only while it is. */
  open: boolean;
  /** True while a request is in flight — dismisses neither on Escape nor on the backdrop. */
  disabled?: boolean;
  /** The caller's ONE dismissal path. It owns dirty guards, cleanup and state. */
  onDismiss: () => void;
}

export interface DismissableOverlay {
  /** Spread onto the full-screen backdrop so a click on the EMPTY area dismisses. */
  backdropProps: {
    onClick: (event: React.MouseEvent<HTMLElement>) => void;
  };
}

export function useDismissableOverlay({
  open,
  disabled = false,
  onDismiss,
}: DismissableOverlayOptions): DismissableOverlay {
  /**
   * The layer's identity in the stack. One symbol per MOUNTED surface, so two dialogs of
   * the same component (a list row's own confirm, say) are still two distinct layers.
   */
  const layerId = React.useRef<symbol>(Symbol('dismissable-overlay'));
  const latest = React.useRef({ onDismiss, disabled });

  // No dependency array on purpose: the listener registered below is bound once per open
  // state and always reads the CURRENT handler and flag from here.
  React.useEffect(() => {
    latest.current = { onDismiss, disabled };
  });

  React.useEffect(() => {
    if (!open) return;

    const id = layerId.current;
    layerStack.push(id);

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      // Only the topmost open layer reacts: one Escape closes one popup.
      if (layerStack[layerStack.length - 1] !== id) return;
      if (latest.current.disabled) return;
      latest.current.onDismiss();
    };

    document.addEventListener('keydown', onKeyDown);

    return () => {
      document.removeEventListener('keydown', onKeyDown);
      // `lastIndexOf`: a StrictMode double-invoke pushes the same id twice, and removing
      // by identity (never by position) keeps the remaining entries in the right order.
      const index = layerStack.lastIndexOf(id);
      if (index !== -1) layerStack.splice(index, 1);
    };
  }, [open]);

  const backdropProps = React.useMemo(
    () => ({
      onClick: (event: React.MouseEvent<HTMLElement>) => {
        if (disabled) return;
        // The EMPTY area only — never a click inside the panel.
        if (event.target !== event.currentTarget) return;
        onDismiss();
      },
    }),
    [disabled, onDismiss]
  );

  return { backdropProps };
}
