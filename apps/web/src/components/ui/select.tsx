import * as React from 'react';
import { ChevronDown } from 'lucide-react';
import { cn } from '@/lib/utils';

export interface SelectOption {
  value: string;
  label: string;
}

export interface SelectProps
  extends Omit<React.SelectHTMLAttributes<HTMLSelectElement>, 'onChange'> {
  label?: string;
  options: SelectOption[];
  /**
   * An icon rendered at the field's INLINE START (right in RTL); the dropdown
   * chevron stays at the end — the same contract `Input.icon` declares, so a
   * form's fields line up.
   */
  icon?: React.ReactNode;
  /** Extra content rendered under the control. */
  hint?: React.ReactNode;
  onChange?: React.ChangeEventHandler<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>;
}

/**
 * The platform select. Renders its own chevron (`appearance-none` hides the
 * native arrow): the chevron is inset from the inline end and rotates 180°
 * while the dropdown is open — tracking open state manually, because no CSS
 * pseudo-class exposes it cross-browser.
 */
export const Select = React.forwardRef<HTMLSelectElement, SelectProps>(
  ({ label, options, icon, hint, className = '', onClick, onChange, onBlur, onKeyDown, ...props }, ref) => {
    const [expanded, setExpanded] = React.useState(false);
    return (
      <div className="w-full">
        {label && (
          <label className="mb-2 block text-sm font-medium text-foreground" htmlFor={props.id ?? props.name}>
            {label}
            {props.required && <span className="text-destructive mr-1">*</span>}
          </label>
        )}
        <div className="relative">
          <select
            ref={ref}
            className={`w-full appearance-none rounded-md border border-input bg-surface px-4 py-2 pe-11 text-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20 ${icon ? 'ps-10' : ''} ${className}`}
            {...props}
            onClick={(event) => {
              setExpanded((prev) => !prev);
              onClick?.(event);
            }}
            onChange={(event) => {
              setExpanded(false);
              onChange?.(event);
            }}
            onBlur={(event) => {
              setExpanded(false);
              onBlur?.(event);
            }}
            onKeyDown={(event) => {
              if ([' ', 'Enter', 'ArrowDown', 'ArrowUp'].includes(event.key)) setExpanded(true);
              if (event.key === 'Escape') setExpanded(false);
              onKeyDown?.(event);
            }}
          >
            {options.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
          <ChevronDown
            aria-hidden="true"
            className={cn(
              'pointer-events-none absolute end-4 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground transition-transform duration-200',
              expanded && 'rotate-180',
            )}
          />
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
Select.displayName = 'Select';
