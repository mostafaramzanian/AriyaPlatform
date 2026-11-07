'use client';

import type { LucideIcon } from 'lucide-react';

/**
 * THE RECOVERY FLOW'S ONE FIELD — the dark control the approved design draws.
 *
 * WHY IT EXISTS. Both halves of the reset flow are obsidian cards, and the platform's shared `Input`
 * is a THEME-THEMED control: its surface and its ink come from `--background`/`--foreground`, which on
 * these pages resolve to the LIGHT palette (the pages are dark by their own classes, not by the
 * theme). Rendering it inside the card produced white fields with dark labels on a near-black
 * surface — measured on `/reset-password` at 375px, which is why step 2 is no longer allowed to use
 * it. One component, used by both steps, is also one place where the field's focus ring, icon
 * padding, hint and required marker can drift from the design.
 *
 * WHY NOT `className` OVERRIDES ON THE SHARED COMPONENT: the same lesson `AuthPageHeader` records —
 * base utilities and overrides are separate rules in one stylesheet, so which one wins is decided by
 * stylesheet order, not by the order they are written in a class attribute. A dedicated control
 * cannot lose that argument.
 *
 * The layout is the design's own: a `text-xs` label with the required asterisk, a relative wrapper
 * for the leading icon (`pr-11` reserves its column), the field itself, then the hint. `dir="ltr"` is
 * for the VALUE only (an address or a number), never for the label.
 */
interface RecoveryFieldProps {
  id: string;
  name: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  type?: 'text' | 'email' | 'tel' | 'password';
  placeholder?: string;
  autoComplete?: string;
  inputMode?: 'text' | 'email' | 'tel' | 'numeric';
  dir?: 'ltr' | 'rtl';
  maxLength?: number;
  minLength?: number;
  required?: boolean;
  disabled?: boolean;
  /** One line under the field, in the design's muted voice. */
  hint?: string;
  /** The leading icon, drawn inside the field's right padding (RTL). */
  icon?: LucideIcon;
  /** The test handle, applied to the INPUT so a test types where a person types. */
  testId?: string;
}

export function RecoveryField({
  id,
  name,
  label,
  value,
  onChange,
  type = 'text',
  placeholder,
  autoComplete,
  inputMode,
  dir = 'ltr',
  maxLength,
  minLength,
  required = true,
  disabled = false,
  hint,
  icon: Icon,
  testId,
}: RecoveryFieldProps) {
  const hintId = hint ? `${id}-hint` : undefined;

  return (
    <div className="group">
      <label
        htmlFor={id}
        className="mb-2 block text-xs font-medium text-slate-300 transition-colors group-focus-within:text-blue-300 sm:text-sm"
      >
        {label}{' '}
        {required && (
          <span className="font-bold text-rose-500" aria-hidden="true">
            *
          </span>
        )}
      </label>

      <div className="relative">
        {Icon && (
          <span className="pointer-events-none absolute inset-y-0 right-0 flex items-center pr-3.5 text-slate-500 transition-colors duration-200 group-focus-within:text-blue-400">
            <Icon className="h-5 w-5" aria-hidden="true" />
          </span>
        )}
        <input
          id={id}
          name={name}
          type={type}
          dir={dir}
          inputMode={inputMode}
          autoComplete={autoComplete}
          required={required}
          disabled={disabled}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder={placeholder}
          maxLength={maxLength}
          minLength={minLength}
          aria-describedby={hintId}
          data-testid={testId}
          className={`recovery-field block w-full rounded-xl border border-slate-700/80 bg-[#131a28] py-3 pl-4 font-mono text-sm text-slate-100 placeholder-slate-500 transition-all duration-200 hover:border-slate-600 disabled:opacity-60 ${
            Icon ? 'pr-11' : 'pr-4'
          }`}
        />
      </div>

      {hint && (
        <p id={hintId} className="mt-2 text-[11px] leading-5 text-slate-500">
          {hint}
        </p>
      )}
    </div>
  );
}
