'use client';

import * as React from 'react';
import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react';
import { cn } from '@/lib/utils';
import { DropdownPanel } from '@/components/ui/dropdown-panel';
import {
  formatJalali,
  isoFromJalali,
  jalaliFromIso,
  jalaliMonthLength,
  jalaliWeekday,
  JALALI_MONTH_NAMES,
  JALALI_WEEKDAY_NAMES,
  parseJalaliText,
  toFaDigits,
  todayJalali,
  type JalaliDate,
} from '@/lib/jalali';

/**
 * A Jalali-first replacement for `<input type="date">`.
 *
 * The contract is deliberately identical: `value` is a Gregorian `YYYY-MM-DD`
 * string (the same shape the API and `type="date"` use) and `onChange` fires a
 * synthetic change event whose `target.value` is that ISO day — so every call
 * site keeps working by only swapping the element.
 *
 * What the operator sees and types is always شمسی: `۱۴۰۳/۰۸/۱۵`. Both ASCII
 * and Persian digits are accepted while typing; an unparseable draft is kept
 * until blur, then reverts to the last valid value.
 */
export interface JalaliDateInputProps extends Omit<
  React.InputHTMLAttributes<HTMLInputElement>,
  'value' | 'onChange' | 'onFocus' | 'onSelect'
> {
  /** Ignored — the control is always a Jalali text field. Accepted so `type="date"` call sites spread cleanly. */
  type?: string;
  /** Gregorian `YYYY-MM-DD` — identical to `<input type="date">`. */
  value: string;
  onChange: (event: React.ChangeEvent<HTMLInputElement>) => void;
  showTodayShortcut?: boolean;
}

function emitChange(
  onChange: JalaliDateInputProps['onChange'],
  name: string | undefined,
  value: string
): void {
  onChange({ target: { value, name } } as React.ChangeEvent<HTMLInputElement>);
}

export function JalaliDateInput({
  id,
  name,
  value,
  onChange,
  onBlur,
  disabled,
  required,
  min,
  max,
  placeholder = '۱۴۰۳/۰۸/۱۵',
  className,
  type: _type,
  showTodayShortcut = false,
  ...rest
}: JalaliDateInputProps) {
  const [open, setOpen] = React.useState(false);
  const [openSelect, setOpenSelect] = React.useState<'month' | 'year' | null>(null);
  const [draft, setDraft] = React.useState<string | null>(null);
  const [view, setView] = React.useState<JalaliDate>(() => todayJalali());
  const rootRef = React.useRef<HTMLDivElement>(null);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const panelId = React.useId();

  const selected = jalaliFromIso(value);
  const today = todayJalali();
  const minYear = jalaliFromIso(typeof min === 'string' ? min : null)?.jy ?? today.jy - 100;
  const maxYear = jalaliFromIso(typeof max === 'string' ? max : null)?.jy ?? today.jy + 15;
  const yearOptions = React.useMemo(() => {
    const lo = Math.min(minYear, view.jy);
    const hi = Math.max(maxYear, view.jy);
    return Array.from({ length: hi - lo + 1 }, (_, i) => hi - i);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [minYear, maxYear]);

  const openPicker = () => {
    if (disabled) return;
    setView(selected ?? todayJalali());
    setOpen(true);
  };

  React.useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const shiftMonth = (delta: number) => {
    setView((prev) => {
      let jy = prev.jy;
      let jm = prev.jm + delta;
      if (jm < 1) {
        jm = 12;
        jy -= 1;
      } else if (jm > 12) {
        jm = 1;
        jy += 1;
      }
      return { jy, jm, jd: Math.min(prev.jd, jalaliMonthLength(jy, jm)) };
    });
  };

  const pickDayInto = (j: JalaliDate) => {
    const iso = isoFromJalali(j.jy, j.jm, j.jd);
    if (!iso) return;
    if (min && iso < min) return;
    if (max && iso > max) return;
    setDraft(null);
    emitChange(onChange, name, iso);
    setOpen(false);
  };

  const pickDay = (jd: number) => pickDayInto({ ...view, jd });

  const commitDraft = () => {
    if (draft === null) return;
    const iso = parseJalaliText(draft);
    if (iso && (!min || iso >= min) && (!max || iso <= max)) {
      emitChange(onChange, name, iso);
    }
    setDraft(null);
  };

  const display = draft ?? (selected ? formatJalali(value) : '');

  // The month's grid: leading blanks for the 1st's weekday, then 1..length.
  const firstWeekday = jalaliWeekday(view.jy, view.jm, 1);
  const days = jalaliMonthLength(view.jy, view.jm);
  const cells: Array<number | null> = [
    ...Array<null>(firstWeekday).fill(null),
    ...Array.from({ length: days }, (_, i) => i + 1),
  ];

  const isDisabledDay = (jd: number): boolean => {
    const iso = isoFromJalali(view.jy, view.jm, jd);
    if (!iso) return true;
    if (min && iso < min) return true;
    if (max && iso > max) return true;
    return false;
  };

  return (
    <div ref={rootRef} className="relative">
      <input
        ref={inputRef}
        id={id}
        name={name}
        type="text"
        inputMode="numeric"
        dir="ltr"
        autoComplete="off"
        role="combobox"
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-controls={panelId}
        placeholder={placeholder}
        disabled={disabled}
        required={required}
        value={display}
        onFocus={openPicker}
        onClick={openPicker}
        onChange={(event) => {
          const text = event.target.value;
          setDraft(text);
          const iso = parseJalaliText(text);
          if (iso && (!min || iso >= min) && (!max || iso <= max)) {
            emitChange(onChange, name, iso);
            setView(jalaliFromIso(iso) ?? view);
            // `draft` is kept as typed — clearing it here would reformat the
            // field mid-keystroke and eat the trailing digits.
          }
        }}
        onBlur={(event) => {
          commitDraft();
          onBlur?.(event);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            commitDraft();
            setOpen(false);
          }
        }}
        className={cn(
          'w-full rounded-xl border border-input bg-surface px-4 py-2 ps-10 text-foreground transition placeholder:text-muted-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/30 disabled:cursor-not-allowed disabled:opacity-60',
          className
        )}
        {...rest}
      />
      <button
        type="button"
        aria-label="باز کردن تقویم شمسی"
        disabled={disabled}
        onClick={() => (open ? setOpen(false) : openPicker())}
        className="absolute start-3 top-1/2 -translate-y-1/2 text-muted-foreground transition hover:text-foreground disabled:opacity-50"
        tabIndex={-1}
      >
        <CalendarDays className="h-4 w-4" aria-hidden="true" />
      </button>

      <DropdownPanel
        open={open}
        id={panelId}
        role="dialog"
        aria-label="تقویم شمسی"
        className="absolute end-0 z-30 mt-2 w-72 overflow-hidden rounded-2xl border border-border bg-popover p-3 shadow-elevated"
      >
        <div className="mb-2 flex items-center justify-between gap-1">
          <button
            type="button"
            aria-label="ماه قبل"
            onClick={() => shiftMonth(-1)}
            className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-muted-foreground transition hover:bg-secondary hover:text-foreground"
          >
            <ChevronRight className="h-4 w-4" aria-hidden="true" />
          </button>
          <div className="flex min-w-0 items-center gap-1">
            <span className="relative">
              <select
                aria-label="ماه"
                value={view.jm}
                onChange={(event) => {
                  setOpenSelect(null);
                  setView((v) => ({ ...v, jm: Number(event.target.value) }));
                }}
                onClick={() => setOpenSelect((s) => (s === 'month' ? null : 'month'))}
                onBlur={() => setOpenSelect(null)}
                className="h-8 min-w-0 appearance-none rounded-lg bg-transparent ps-1 pe-5 text-sm font-bold text-foreground transition hover:bg-secondary focus:outline-none"
              >
                {JALALI_MONTH_NAMES.map((name, i) => (
                  <option key={name} value={i + 1}>
                    {name}
                  </option>
                ))}
              </select>
              <ChevronDown
                aria-hidden="true"
                className={cn(
                  'pointer-events-none absolute end-1 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground transition-transform duration-200',
                  openSelect === 'month' && 'rotate-180'
                )}
              />
            </span>
            <span className="relative">
              <select
                aria-label="سال"
                value={view.jy}
                onChange={(event) => {
                  setOpenSelect(null);
                  setView((v) => ({
                    ...v,
                    jy: Number(event.target.value),
                    jd: Math.min(v.jd, jalaliMonthLength(Number(event.target.value), v.jm)),
                  }));
                }}
                onClick={() => setOpenSelect((s) => (s === 'year' ? null : 'year'))}
                onBlur={() => setOpenSelect(null)}
                className="h-8 appearance-none rounded-lg bg-transparent ps-1 pe-5 text-sm font-bold tabular-nums text-foreground transition hover:bg-secondary focus:outline-none"
              >
                {yearOptions.map((jy) => (
                  <option key={jy} value={jy}>
                    {toFaDigits(jy)}
                  </option>
                ))}
              </select>
              <ChevronDown
                aria-hidden="true"
                className={cn(
                  'pointer-events-none absolute end-1 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground transition-transform duration-200',
                  openSelect === 'year' && 'rotate-180'
                )}
              />
            </span>
          </div>
          <button
            type="button"
            aria-label="ماه بعد"
            onClick={() => shiftMonth(1)}
            className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-muted-foreground transition hover:bg-secondary hover:text-foreground"
          >
            <ChevronLeft className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
        {showTodayShortcut && (
          <button
            type="button"
            onClick={() => pickDayInto(todayJalali())}
            className="mt-2 w-full rounded-xl border border-border py-2 text-sm font-semibold text-foreground transition hover:bg-secondary"
          >
            برو به امروز
          </button>
        )}
        <div className="grid grid-cols-7 gap-0.5 text-center">
          {JALALI_WEEKDAY_NAMES.map((d) => (
            <span key={d} className="py-1 text-[11px] font-medium text-muted-foreground">
              {d}
            </span>
          ))}
          {cells.map((jd, i) =>
            jd === null ? (
              <span key={`blank-${i}`} />
            ) : (
              <button
                key={jd}
                type="button"
                disabled={isDisabledDay(jd)}
                onClick={() => pickDay(jd)}
                aria-pressed={
                  selected?.jy === view.jy && selected?.jm === view.jm && selected.jd === jd
                }
                className={cn(
                  'grid h-8 place-items-center rounded-lg text-xs tabular-nums transition',
                  selected?.jy === view.jy && selected?.jm === view.jm && selected.jd === jd
                    ? 'bg-primary font-bold text-primary-foreground'
                    : today.jy === view.jy && today.jm === view.jm && today.jd === jd
                      ? 'border border-primary/50 text-primary hover:bg-primary/10'
                      : 'text-foreground hover:bg-secondary',
                  'disabled:cursor-not-allowed disabled:opacity-30 disabled:hover:bg-transparent'
                )}
              >
                {toFaDigits(jd)}
              </button>
            )
          )}
        </div>
        <div className="mt-2 flex items-center justify-between border-t border-border/60 pt-2">
          {!showTodayShortcut && (
            <button
              type="button"
              onClick={() => pickDayInto(todayJalali())}
              className="text-xs font-medium text-primary transition hover:underline"
            >
              امروز
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setDraft(null);
              emitChange(onChange, name, '');
              setOpen(false);
            }}
            className="text-xs text-muted-foreground transition hover:text-foreground"
          >
            پاک کردن
          </button>
        </div>
      </DropdownPanel>
    </div>
  );
}
