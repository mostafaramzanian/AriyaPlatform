'use client';

import * as React from 'react';

import { useLoginSurface } from './LoginSurfaceProvider';

/**
 * THE DEMO ACCOUNT CALLOUT, with the credential moved OUT of the bundle.
 *
 * WHAT CHANGED, AND WHY IT MATTERS MORE THAN IT LOOKS. The old form rendered
 * `admin@localhost / ChangeMe123!` as literals behind a `NODE_ENV !== 'production'` check: the
 * credential shipped in the JavaScript every visitor downloads, and whether it was displayed
 * depended on a build-time flag that a self-hosted deployment is free to get wrong. Now:
 *
 *  - the platform decides (it publishes nothing in production, whatever the environment holds);
 *  - the values come from the deployment's own configuration (`DEMO_ACCOUNT_*`), so the account the
 *    box names is the account an operator seeded;
 *  - and when there is nothing configured, the box is not rendered at all — an absent affordance
 *    rather than an empty promise.
 *
 * The auto-fill button is the design's one genuinely useful interaction, kept as designed: it fills
 * the form's two fields and says so, for as long as it takes to read.
 */
export interface LoginDemoBoxProps {
  /** Fills the sign-in form. Owned by the form, so the credential never travels through a DOM read. */
  onFill: (credentials: { identity: string; password: string }) => void;
}

export function LoginDemoBox({ onFill }: LoginDemoBoxProps) {
  const { surface, isUnreachable } = useLoginSurface();
  const [didFill, setDidFill] = React.useState(false);
  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  React.useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    []
  );

  const demo = surface?.demo;
  // Nothing configured, or nothing known (an unreachable platform publishes neither).
  if (isUnreachable || !demo?.enabled || !demo.identity || !demo.password) return null;

  const identity = demo.identity;
  const password = demo.password;

  const fill = () => {
    onFill({ identity, password });
    setDidFill(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setDidFill(false), 1600);
  };

  return (
    <div className="login-anim-demo mt-6 pt-5 border-t border-slate-800/70">
      <div className="bg-slate-900/90 hover:bg-slate-900 rounded-2xl p-3.5 border border-dashed border-brand-500/30 hover:border-brand-500/50 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs transition-colors duration-200">
        <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2.5 text-slate-300">
          <span className="relative flex h-2 w-2" aria-hidden="true">
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-amber-400 opacity-75" />
            <span className="relative inline-flex rounded-full h-2 w-2 bg-amber-500" />
          </span>
          <span>حساب آزمایشی پیش‌فرض:</span>
          {/*
            `dir="ltr"` and `select-all`: an address and a password are Latin text with no RTL
            semantics, and the whole point of showing them is that somebody copies them.
          */}
          <code
            dir="ltr"
            data-testid="login-demo-credentials"
            className="bg-slate-950 px-2.5 py-1 rounded-md text-brand-300 font-mono text-[11px] border border-slate-800 hover:border-slate-700 transition-colors select-all break-all"
          >
            {identity} / {password}
          </code>
        </div>

        <button
          type="button"
          onClick={fill}
          data-testid="login-demo-fill"
          className={`whitespace-nowrap px-3 py-1 rounded-lg border font-medium transition-all duration-150 text-xs ${
            didFill
              ? 'bg-emerald-500/20 text-emerald-400 border-emerald-500/50 scale-105'
              : 'bg-brand-500/15 hover:bg-brand-500/25 text-brand-400 hover:text-brand-300 border-brand-500/30 hover:border-brand-500/50 active:scale-95'
          }`}
        >
          {didFill ? 'درج شد ✓' : 'درج خودکار اطلاعات'}
        </button>
      </div>
    </div>
  );
}
