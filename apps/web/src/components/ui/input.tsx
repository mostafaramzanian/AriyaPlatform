import * as React from 'react';
import { JalaliDateInput } from '@/components/ui/jalali-date-input';

export interface InputProps
  extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'onChange'> {
  label?: string;
  /**
   * An icon rendered at the field's INLINE START (right in RTL), inset from the edge and
   * never focusable. Passing it here — rather than wrapping the input per call site —
   * is what keeps the extra end padding and the icon's position in one place, so two
   * forms cannot disagree about where the icon sits.
   */
  icon?: React.ReactNode;
  /** Extra content rendered under the control (a dual-format value, a helper note). */
  hint?: React.ReactNode;
  onChange?: React.ChangeEventHandler<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>;
}

export const Input = React.forwardRef<HTMLInputElement, InputProps>(
  ({ label, icon, hint, className = '', ...props }, ref) => {
    return (
      <div className="w-full">
        {label && (
          <label className="mb-2 block text-sm font-medium text-foreground" htmlFor={props.id ?? props.name}>
            {label}
            {props.required && <span className="text-destructive mr-1">*</span>}
          </label>
        )}
        <div className="relative">
          {props.type === 'date' ? (
            /*
             * `type="date"` ALWAYS renders the Jalali picker. The wire contract is
             * untouched — `value`/`onChange` still carry Gregorian `YYYY-MM-DD` —
             * while the operator sees, types and picks شمسی days. The component
             * renders its own calendar icon, so `icon` is intentionally ignored.
             */
            <JalaliDateInput
              {...props}
              value={typeof props.value === 'string' ? props.value : String(props.value ?? '')}
              onChange={(event) => props.onChange?.(event)}
              className={className}
            />
          ) : (
            <input
              ref={ref}
              className={`w-full rounded-xl border border-input bg-surface px-4 py-2 text-foreground transition placeholder:text-muted-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/30 ${icon ? 'ps-10' : ''} ${className}`}
              {...props}
            />
          )}
          {icon && (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-muted-foreground [&>svg]:h-4 [&>svg]:w-4"
            >
              {icon}
            </span>
          )}
        </div>
        {hint && <div className="mt-1.5 text-xs text-muted-foreground">{hint}</div>}
      </div>
    );
  }
);
Input.displayName = 'Input';
