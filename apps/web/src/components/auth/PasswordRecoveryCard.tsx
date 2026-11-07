import * as React from 'react';

/**
 * THE RECOVERY CARD'S SHELL — the approved screen's glass container, and nothing else.
 *
 * WHY IT IS A SHELL. Exactly the reason `LoginCard` is one: the card is the border, the blur, the
 * animated hairline and the entrance motion, while the form inside it owns state and talks to the
 * API. Keeping them apart means the card can be rendered in a test without the recovery machinery,
 * and the form can be tested without the atmosphere — and the reset screen (step 2) can reuse the
 * same container, so the two halves of one flow cannot drift apart visually.
 *
 * WHAT IS NEW COMPARED WITH `LoginCard`. The sign-in card draws one flowing hairline along its top
 * edge. This design draws a gradient that travels around the WHOLE border, so that is a masked
 * pseudo-element ring (`recovery-card-border` in the stylesheet) on a surface whose shape, blur and
 * shadow are otherwise the sign-in card's.
 */
export function PasswordRecoveryCard({ children }: { children: React.ReactNode }) {
  return (
    <section
      className="recovery-card-border login-anim-card relative rounded-3xl border border-slate-800/90 bg-obsidian-surface/85 p-6 shadow-card-glow backdrop-blur-2xl transition-shadow duration-300 sm:p-10"
      data-testid="recovery-card"
    >
      {children}
    </section>
  );
}
