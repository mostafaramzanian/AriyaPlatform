'use client';

import * as React from 'react';
import { Check, ChevronDown } from 'lucide-react';

import { DropdownPanel } from '@/components/ui/dropdown-panel';

/**
 * The platform's single-answer dropdown — the same open/close motion as the account menu
 * (`DropdownPanel`), applied to what used to be a native `<select>`.
 *
 * WHY NOT A NATIVE SELECT: the browser's own popup is OS-drawn and cannot be styled or
 * animated at all — that is why the account menu feels smooth and a `<select>` never
 * could. This component is the replacement for the redesigned surfaces; legacy screens
 * keep their native control until they are migrated.
 *
 * THE CONTROL CONTRACT:
 *   - `value` / `onChange` mirror a controlled `<select>`: the trigger always shows the
 *     current option's label, and picking an option calls `onChange` with its value.
 *   - An option with an EMPTY `value` acts as «همه» / clear — selectable like any other.
 *   - `placeholder` shows when no option matches `value` (e.g. before data loads).
 *   - For an HTML form: render a real `<input type="hidden" name={name}>` by passing
 *     `name`; React-driven forms need nothing extra.
 *
 * ACCESSIBILITY: `role="combobox"` semantics via `aria-haspopup="listbox"`, roving
 * highlight with ArrowUp/ArrowDown/Home/End, Enter/Space to commit, Escape to close and
 * refocus the trigger — the ARIA listbox-button pattern.
 */
export interface CoreSelectOption {
  value: string;
  label: string;
}

export function CoreSelect({
  id,
  name,
  value,
  onChange,
  options,
  placeholder = 'انتخاب کنید…',
  disabled = false,
  className = '',
  triggerClassName = 'flex w-full items-center justify-between gap-2 rounded-xl border border-border bg-background px-3 py-2.5 text-sm text-foreground outline-none transition focus:border-ring disabled:cursor-not-allowed disabled:opacity-50',
  listClassName = '',
  testId,
  ariaLabel,
  ariaLabelledBy,
}: {
  id?: string;
  /** When set, a hidden input carries the value so a native form submit sees it. */
  name?: string;
  value: string;
  onChange: (value: string) => void;
  options: CoreSelectOption[];
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  /** Trigger styling — defaults to the platform's field look; override per surface. */
  triggerClassName?: string;
  listClassName?: string;
  testId?: string;
  ariaLabel?: string;
  /**
   * The visible label's element id — a `<button>` cannot be `htmlFor`-associated, so the
   * trigger carries `aria-labelledby` to keep the field named for assistive tech AND for
   * `getByLabelText` queries.
   */
  ariaLabelledBy?: string;
}) {
  const [open, setOpen] = React.useState(false);
  const [highlight, setHighlight] = React.useState(-1);
  const rootRef = React.useRef<HTMLDivElement>(null);
  const listRef = React.useRef<HTMLUListElement>(null);
  const reactId = React.useId();
  const listboxId = id ? `${id}-listbox` : `${reactId}-listbox`;

  const selected = options.find((option) => option.value === value);

  // Click-outside closes; the trigger's own toggle handles its press.
  React.useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [open]);

  const commit = (option: CoreSelectOption) => {
    onChange(option.value);
    setOpen(false);
  };

  const openList = (startAt: number) => {
    setOpen(true);
    setHighlight(startAt >= 0 ? startAt : options.findIndex((o) => o.value === value));
  };

  /**
   * One handler on the wrapper: while closed, arrows/Enter/Space open; while open, the
   * same keys drive the roving highlight because focus stays on the trigger (the ARIA
   * listbox-button pattern) and events bubble up.
   */
  const onKeyDown = (event: React.KeyboardEvent) => {
    if (!open) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        openList(options.findIndex((o) => o.value === value));
      } else if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        openList(options.findIndex((o) => o.value === value));
      }
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      setOpen(false);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      setHighlight((current) => {
        const delta = event.key === 'ArrowDown' ? 1 : -1;
        return Math.min(options.length - 1, Math.max(0, current + delta));
      });
    } else if (event.key === 'Home') {
      event.preventDefault();
      setHighlight(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      setHighlight(options.length - 1);
    } else if ((event.key === 'Enter' || event.key === ' ') && highlight >= 0) {
      event.preventDefault();
      commit(options[highlight]);
    }
  };

  // Keep the highlighted row inside the scroll window.
  React.useEffect(() => {
    if (!open || highlight < 0) return;
    listRef.current
      ?.querySelectorAll('[role="option"]')
      [highlight]?.scrollIntoView?.({ block: 'nearest' });
  }, [open, highlight]);

  return (
    <div ref={rootRef} className={`relative ${className}`} onKeyDown={onKeyDown}>
      {name !== undefined && <input type="hidden" name={name} value={value} />}
      <button
        type="button"
        id={id}
        data-testid={testId}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
        aria-activedescendant={open && highlight >= 0 ? `${listboxId}-opt-${highlight}` : undefined}
        onClick={() =>
          setOpen((current) => {
            if (!current) setHighlight(options.findIndex((o) => o.value === value));
            return !current;
          })
        }
        className={triggerClassName}
      >
        <span className={`truncate ${selected ? '' : 'text-muted-foreground'}`}>
          {selected?.label ?? placeholder}
        </span>
        <ChevronDown
          className={`h-4 w-4 shrink-0 text-muted-foreground transition-transform duration-200 ${open ? 'rotate-180' : ''}`}
          aria-hidden="true"
        />
      </button>

      <DropdownPanel
        open={open}
        className="absolute z-50 mt-1.5 w-full min-w-[10rem] rounded-xl border border-border bg-card p-1 shadow-xl"
      >
        <ul
          ref={listRef}
          id={listboxId}
          role="listbox"
          aria-label={ariaLabel}
          className={`max-h-60 overflow-y-auto ${listClassName}`}
        >
          {options.length === 0 ? (
            <li className="px-3 py-2 text-xs text-muted-foreground">گزینه‌ای موجود نیست</li>
          ) : (
            options.map((option, index) => (
              <li
                key={option.value || `empty-${index}`}
                id={`${listboxId}-opt-${index}`}
                role="option"
                aria-selected={option.value === value}
                data-testid={testId ? `${testId}-option-${option.value || 'empty'}` : undefined}
                onMouseEnter={() => setHighlight(index)}
                onClick={() => commit(option)}
                className={`flex cursor-pointer items-center justify-between gap-2 rounded-lg px-3 py-2 text-sm transition-colors ${
                  index === highlight
                    ? 'bg-secondary text-foreground'
                    : option.value === value
                      ? 'text-primary'
                      : 'text-foreground'
                }`}
              >
                <span className="truncate">{option.label}</span>
                {option.value === value && (
                  <Check className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
                )}
              </li>
            ))
          )}
        </ul>
      </DropdownPanel>
    </div>
  );
}
