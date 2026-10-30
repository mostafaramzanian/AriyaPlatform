'use client';

import * as React from 'react';

/**
 * Platform-wide `<select>` open-state tracker.
 *
 * THE BUG IT FIXES: the chevron flip used to key on `:focus`, but a `<select>` KEEPS its
 * focus after the native dropdown closes (option picked, Escape pressed), so the chevron
 * stayed flipped until the user clicked elsewhere. There is no CSS pseudo-class for the
 * popup's open state, so this effect drives an explicit `data-open` attribute instead —
 * one delegated listener set covers every select on every page, past and future, with no
 * markup changes.
 *
 * THE STATE RULES (they mirror how each browser actually drives the native popup):
 *   - `mousedown` on a select toggles: a press either opens the popup or, when it is
 *     already open, a second press on the control dismisses it.
 *   - `change` closes it: picking an option always dismisses the popup. On a CLOSED
 *     select arrow-key value changes also fire `change`, which just clears an attribute
 *     that was never set — harmless.
 *   - `focusout` closes it: clicking away dismisses the popup.
 *   - Keyboard: `Space`, `Alt+ArrowDown`, `Alt+ArrowUp` and `F4` open it; `Escape`,
 *     `Enter` and `Tab` dismiss it.
 *
 * Worst case is a one-frame desync on an exotic path, never a stuck state: any `change`
 * or `focusout` re-asserts closed.
 */
export function SelectChevronTracker() {
  React.useEffect(() => {
    const setOpen = (select: HTMLSelectElement, open: boolean) => {
      if (open) {
        select.setAttribute('data-open', '');
      } else {
        select.removeAttribute('data-open');
      }
    };

    const selectOf = (event: Event): HTMLSelectElement | null => {
      const target = event.target;
      return target instanceof HTMLSelectElement ? target : null;
    };

    const onMouseDown = (event: Event) => {
      const select = selectOf(event);
      // Only the PRIMARY button drives the popup: a right-click fires
      // `mousedown` on the select but opens the context menu instead, which
      // used to leave `data-open` set — the closed select kept showing a
      // flipped chevron until the next real interaction.
      if (select && (event as MouseEvent).button === 0) {
        setOpen(select, !select.hasAttribute('data-open'));
      }
    };

    // Defensive re-assertion: if a click lands on a select whose popup is NOT
    // actually open (the toggle guessed wrong on an exotic path — e.g. the OS
    // dismissed the popup without a change/focusout reaching us), the browser
    // still fires `click` on the control and this restores the closed state.
    const onClick = (event: Event) => {
      const select = selectOf(event);
      if (!select) return;
      // A click that just OPENED the popup leaves the select focused with the
      // popup on top; we cannot observe that, so only correct the known-stuck
      // case: attribute set but the document has since moved focus away.
      if (select.hasAttribute('data-open') && document.activeElement !== select) {
        setOpen(select, false);
      }
    };

    const onSettle = (event: Event) => {
      const select = selectOf(event);
      if (select) setOpen(select, false);
    };

    const onKeyDown = (event: KeyboardEvent) => {
      const select = selectOf(event);
      if (!select) return;
      if (
        (event.altKey && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) ||
        event.key === ' ' ||
        event.key === 'F4'
      ) {
        setOpen(select, true);
      } else if (event.key === 'Escape' || event.key === 'Enter' || event.key === 'Tab') {
        setOpen(select, false);
      }
    };

    // `mousedown` and `focusout` are captured because they do not bubble usefully for
    // this purpose; `change` and `keydown` bubble fine.
    document.addEventListener('mousedown', onMouseDown, true);
    document.addEventListener('click', onClick, true);
    document.addEventListener('change', onSettle, true);
    document.addEventListener('focusout', onSettle, true);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('mousedown', onMouseDown, true);
      document.removeEventListener('click', onClick, true);
      document.removeEventListener('change', onSettle, true);
      document.removeEventListener('focusout', onSettle, true);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, []);

  return null;
}
