import * as React from 'react';

/**
 * THE SIGN-IN CARD'S SHELL — the design's glass container, and nothing else.
 *
 * WHY IT IS A SHELL AND NOT PART OF THE FORM. The card is what the redesign draws around the
 * sign-in flow: a border, a blur, a hairline of light along its top edge and the entrance motion.
 * The form inside it owns state and talks to the auth context, so keeping the two apart means the
 * card can be rendered in a test (and in a future identical surface) without the auth machinery,
 * and the form can be tested without the atmosphere.
 */
export function LoginCard({ children }: { children: React.ReactNode }) {
  return (
    <div className="bg-obsidian-surface/85 backdrop-blur-2xl border border-slate-800/90 rounded-3xl p-6 sm:p-10 shadow-card-glow relative overflow-hidden transition-all duration-300 hover:border-slate-700/80">
      {/*
        The flowing top edge. `aria-hidden` is unnecessary — the element carries no text and no
        role — and the animation is reduced to a static hairline for reduced-motion visitors by
        the global rule in `styles/globals.css`.
      */}
      <div
        className="absolute top-0 inset-x-0 h-1 bg-gradient-to-r from-transparent via-brand-500 to-transparent opacity-80 login-border-flow"
        aria-hidden="true"
      />
      {children}
    </div>
  );
}
