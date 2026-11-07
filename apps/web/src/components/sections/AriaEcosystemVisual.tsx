/**
 * ARIA — Unified Business Ecosystem (hero visual)
 *
 * A hand-built inline SVG, not a chart: a glass core for the platform, floating UI cards for the
 * business domains, and thin light streams carrying data between them. All motion lives in the
 * scoped `.aev-*` classes below and is fully disabled under `prefers-reduced-motion`.
 *
 * The labels are the platform's real capability families; CRM is deliberately drawn with a
 * dashed, dimmer treatment — it is on the roadmap, not a shipped module.
 */
export default function AriaEcosystemVisual({ className = '' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 880 660"
      role="img"
      aria-label="تصویرسازی اکوسیستم یکپارچهٔ آریا: هستهٔ پلتفرم در مرکز و ماژول‌های کسب‌وکار در اطراف آن"
      className={`h-auto w-full ${className}`}
    >
      <style>{`
        .aev-float-a { animation: aevFloat 7s ease-in-out infinite; }
        .aev-float-b { animation: aevFloat 8.5s ease-in-out -2.4s infinite; }
        .aev-float-c { animation: aevFloat 7.8s ease-in-out -4.1s infinite; }
        .aev-float-d { animation: aevFloat 9.2s ease-in-out -1.3s infinite; }
        .aev-float-e { animation: aevFloat 8s ease-in-out -5.2s infinite; }
        .aev-float-f { animation: aevFloat 7.4s ease-in-out -3s infinite; }
        @keyframes aevFloat {
          0%, 100% { transform: translateY(0); }
          50% { transform: translateY(-7px); }
        }
        .aev-flow {
          stroke-dasharray: 6 14;
          animation: aevStream 3.6s linear infinite;
        }
        @keyframes aevStream {
          to { stroke-dashoffset: -80; }
        }
        .aev-pulse { animation: aevPulse 5s ease-in-out infinite; }
        @keyframes aevPulse {
          0%, 100% { opacity: 0.55; }
          50% { opacity: 1; }
        }
        .aev-drift { animation: aevDrift 11s ease-in-out infinite; }
        @keyframes aevDrift {
          0%, 100% { transform: translate(0, 0); }
          50% { transform: translate(10px, -8px); }
        }
        @media (prefers-reduced-motion: reduce) {
          .aev-float-a, .aev-float-b, .aev-float-c, .aev-float-d, .aev-float-e, .aev-float-f,
          .aev-flow, .aev-pulse, .aev-drift { animation: none; }
        }
      `}</style>

      <defs>
        <radialGradient id="aev-glow" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#3b82f6" stopOpacity="0.28" />
          <stop offset="55%" stopColor="#6366f1" stopOpacity="0.10" />
          <stop offset="100%" stopColor="#0b0f19" stopOpacity="0" />
        </radialGradient>
        <radialGradient id="aev-corefill" cx="50%" cy="38%" r="72%">
          <stop offset="0%" stopColor="#1e293b" />
          <stop offset="60%" stopColor="#131b2e" />
          <stop offset="100%" stopColor="#0d1424" />
        </radialGradient>
        <linearGradient id="aev-coreedge" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#7dd3fc" stopOpacity="0.85" />
          <stop offset="50%" stopColor="#818cf8" stopOpacity="0.6" />
          <stop offset="100%" stopColor="#3b82f6" stopOpacity="0.35" />
        </linearGradient>
        <linearGradient id="aev-stream-l" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor="#38bdf8" stopOpacity="0.05" />
          <stop offset="55%" stopColor="#38bdf8" stopOpacity="0.55" />
          <stop offset="100%" stopColor="#818cf8" stopOpacity="0.85" />
        </linearGradient>
        <linearGradient id="aev-stream-r" x1="1" y1="0" x2="0" y2="0">
          <stop offset="0%" stopColor="#a78bfa" stopOpacity="0.05" />
          <stop offset="55%" stopColor="#818cf8" stopOpacity="0.55" />
          <stop offset="100%" stopColor="#38bdf8" stopOpacity="0.85" />
        </linearGradient>
        <linearGradient id="aev-cardfill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#1a2440" stopOpacity="0.92" />
          <stop offset="100%" stopColor="#141c33" stopOpacity="0.92" />
        </linearGradient>
        <filter id="aev-soft" x="-40%" y="-40%" width="180%" height="180%">
          <feGaussianBlur stdDeviation="10" />
        </filter>
        <filter id="aev-cardshadow" x="-30%" y="-30%" width="160%" height="170%">
          <feDropShadow dx="0" dy="14" stdDeviation="16" floodColor="#020617" floodOpacity="0.55" />
        </filter>
      </defs>

      {/* ambient ground glow — the visual's own floor light */}
      <ellipse cx="440" cy="335" rx="330" ry="240" fill="url(#aev-glow)" />
      <ellipse
        cx="440"
        cy="560"
        rx="250"
        ry="34"
        fill="#2563eb"
        opacity="0.08"
        filter="url(#aev-soft)"
      />

      {/* sparse ambient particles */}
      <g fill="#7dd3fc">
        <circle className="aev-drift" cx="120" cy="70" r="2" opacity="0.5" />
        <circle
          className="aev-drift"
          cx="760"
          cy="80"
          r="1.8"
          opacity="0.4"
          style={{ animationDelay: '-3s' }}
        />
        <circle
          className="aev-drift"
          cx="820"
          cy="420"
          r="2.2"
          opacity="0.35"
          style={{ animationDelay: '-6s' }}
        />
        <circle
          className="aev-drift"
          cx="90"
          cy="560"
          r="1.6"
          opacity="0.4"
          style={{ animationDelay: '-8s' }}
        />
        <circle
          className="aev-drift"
          cx="330"
          cy="52"
          r="1.5"
          opacity="0.45"
          style={{ animationDelay: '-5s' }}
        />
        <circle
          className="aev-drift"
          cx="560"
          cy="600"
          r="1.8"
          opacity="0.35"
          style={{ animationDelay: '-2s' }}
        />
      </g>

      {/* ===== layer 3 (drawn first): light streams, cards → core ===== */}
      <g fill="none" strokeWidth="1.6" strokeLinecap="round">
        {/* left column */}
        <path
          className="aev-flow"
          d="M228 118 C330 128 330 236 372 268"
          stroke="url(#aev-stream-l)"
        />
        <path
          className="aev-flow"
          d="M228 296 C300 300 320 306 352 312"
          stroke="url(#aev-stream-l)"
          style={{ animationDelay: '-1.2s' }}
        />
        <path
          className="aev-flow"
          d="M228 470 C320 452 330 400 366 372"
          stroke="url(#aev-stream-l)"
          style={{ animationDelay: '-2.4s' }}
        />
        {/* right column */}
        <path
          className="aev-flow"
          d="M652 148 C560 160 540 236 508 268"
          stroke="url(#aev-stream-r)"
          style={{ animationDelay: '-0.6s' }}
        />
        <path
          className="aev-flow"
          d="M652 326 C590 328 560 328 528 328"
          stroke="url(#aev-stream-r)"
          style={{ animationDelay: '-1.8s' }}
        />
        <path
          className="aev-flow"
          d="M652 508 C570 492 540 420 514 384"
          stroke="url(#aev-stream-r)"
          style={{ animationDelay: '-3s' }}
        />
      </g>

      {/* ===== layer 1: the platform core ===== */}
      <g>
        {/* outer orbit ring */}
        <circle
          cx="440"
          cy="330"
          r="118"
          fill="none"
          stroke="#3b82f6"
          strokeOpacity="0.22"
          strokeWidth="1"
          strokeDasharray="2 7"
        />
        <circle
          className="aev-pulse"
          cx="440"
          cy="330"
          r="96"
          fill="none"
          stroke="#818cf8"
          strokeOpacity="0.35"
          strokeWidth="1.2"
        />
        {/* faceted core — rotated rounded squares, glass stack */}
        <g filter="url(#aev-cardshadow)">
          <rect
            x="382"
            y="272"
            width="116"
            height="116"
            rx="22"
            transform="rotate(45 440 330)"
            fill="url(#aev-corefill)"
            stroke="url(#aev-coreedge)"
            strokeWidth="1.4"
          />
          <rect
            x="398"
            y="288"
            width="84"
            height="84"
            rx="16"
            transform="rotate(45 440 330)"
            fill="none"
            stroke="#60a5fa"
            strokeOpacity="0.45"
            strokeWidth="1"
          />
        </g>
        {/* inner nucleus */}
        <circle
          className="aev-pulse"
          cx="440"
          cy="330"
          r="30"
          fill="#2563eb"
          opacity="0.35"
          filter="url(#aev-soft)"
        />
        <circle cx="440" cy="330" r="17" fill="url(#aev-coreedge)" />
        <circle cx="434" cy="324" r="5" fill="#e0f2fe" opacity="0.9" />
        {/* orbit satellites */}
        <circle className="aev-pulse" cx="440" cy="212" r="4" fill="#38bdf8" />
        <circle
          className="aev-pulse"
          cx="558"
          cy="330"
          r="4"
          fill="#a78bfa"
          style={{ animationDelay: '-1.6s' }}
        />
        <circle
          className="aev-pulse"
          cx="440"
          cy="448"
          r="4"
          fill="#38bdf8"
          style={{ animationDelay: '-3.2s' }}
        />
        <circle
          className="aev-pulse"
          cx="322"
          cy="330"
          r="4"
          fill="#818cf8"
          style={{ animationDelay: '-2.4s' }}
        />
        {/* core caption */}
        <text x="440" y="490" textAnchor="middle" fontSize="13" fill="#94a3b8" letterSpacing="0.5">
          هستهٔ یکپارچهٔ آریا
        </text>
      </g>

      {/* ===== layer 2: floating module cards ===== */}
      <g fontSize="14" fill="#dbe4f3">
        {/* left column */}
        <g className="aev-float-a" filter="url(#aev-cardshadow)">
          <rect
            x="56"
            y="88"
            width="172"
            height="60"
            rx="14"
            fill="url(#aev-cardfill)"
            stroke="#334155"
            strokeOpacity="0.9"
          />
          <rect
            x="70"
            y="102"
            width="32"
            height="32"
            rx="9"
            fill="#1d4ed8"
            fillOpacity="0.22"
            stroke="#3b82f6"
            strokeOpacity="0.5"
          />
          <path
            d="M79 118h14M79 124h10M82 112h8"
            stroke="#7dd3fc"
            strokeWidth="1.6"
            strokeLinecap="round"
          />
          <text x="163" y="126" textAnchor="middle">
            عملیات کسب‌وکار
          </text>
        </g>
        <g className="aev-float-b" filter="url(#aev-cardshadow)">
          <rect
            x="56"
            y="266"
            width="172"
            height="60"
            rx="14"
            fill="url(#aev-cardfill)"
            stroke="#334155"
            strokeOpacity="0.9"
          />
          <rect
            x="70"
            y="280"
            width="32"
            height="32"
            rx="9"
            fill="#4f46e5"
            fillOpacity="0.22"
            stroke="#818cf8"
            strokeOpacity="0.5"
          />
          <circle cx="86" cy="292" r="4" stroke="#c7d2fe" strokeWidth="1.6" fill="none" />
          <path
            d="M78 304c1.5-4.5 5-6.5 8-6.5s6.5 2 8 6.5"
            stroke="#c7d2fe"
            strokeWidth="1.6"
            strokeLinecap="round"
            fill="none"
          />
          <text x="163" y="304" textAnchor="middle">
            منابع انسانی
          </text>
        </g>
        <g className="aev-float-c" filter="url(#aev-cardshadow)">
          <rect
            x="56"
            y="444"
            width="172"
            height="60"
            rx="14"
            fill="url(#aev-cardfill)"
            stroke="#334155"
            strokeOpacity="0.9"
          />
          <rect
            x="70"
            y="458"
            width="32"
            height="32"
            rx="9"
            fill="#0891b2"
            fillOpacity="0.22"
            stroke="#22d3ee"
            strokeOpacity="0.5"
          />
          <rect
            x="79"
            y="466"
            width="14"
            height="11"
            rx="1.5"
            stroke="#67e8f9"
            strokeWidth="1.6"
            fill="none"
          />
          <path
            d="M79 467.5l7 5 7-5"
            stroke="#67e8f9"
            strokeWidth="1.6"
            fill="none"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <text x="163" y="482" textAnchor="middle">
            مکاتبات
          </text>
        </g>
        {/* right column */}
        <g className="aev-float-d" filter="url(#aev-cardshadow)">
          <rect
            x="652"
            y="118"
            width="172"
            height="60"
            rx="14"
            fill="url(#aev-cardfill)"
            stroke="#334155"
            strokeOpacity="0.9"
          />
          <rect
            x="666"
            y="132"
            width="32"
            height="32"
            rx="9"
            fill="#7c3aed"
            fillOpacity="0.22"
            stroke="#a78bfa"
            strokeOpacity="0.5"
          />
          <circle cx="674" cy="144" r="3" stroke="#ddd6fe" strokeWidth="1.5" fill="none" />
          <circle cx="690" cy="140" r="3" stroke="#ddd6fe" strokeWidth="1.5" fill="none" />
          <circle cx="686" cy="154" r="3" stroke="#ddd6fe" strokeWidth="1.5" fill="none" />
          <path
            d="M676.5 142.5l9-1.5M677.5 146.5l6 5M690 143l-2.5 8"
            stroke="#ddd6fe"
            strokeWidth="1.4"
            strokeLinecap="round"
          />
          <text x="756" y="156" textAnchor="middle">
            گردش کار
          </text>
        </g>
        <g className="aev-float-e" filter="url(#aev-cardshadow)">
          <rect
            x="652"
            y="296"
            width="172"
            height="60"
            rx="14"
            fill="url(#aev-cardfill)"
            stroke="#334155"
            strokeOpacity="0.9"
          />
          <rect
            x="666"
            y="310"
            width="32"
            height="32"
            rx="9"
            fill="#1d4ed8"
            fillOpacity="0.22"
            stroke="#60a5fa"
            strokeOpacity="0.5"
          />
          <path
            d="M674 334v-8M682 334v-13M690 334v-6"
            stroke="#93c5fd"
            strokeWidth="2"
            strokeLinecap="round"
          />
          <text x="756" y="334" textAnchor="middle">
            گزارش و تحلیل
          </text>
        </g>
        {/* CRM — roadmap treatment: dashed edge, dimmer */}
        <g className="aev-float-f" filter="url(#aev-cardshadow)">
          <rect
            x="652"
            y="478"
            width="172"
            height="60"
            rx="14"
            fill="#151d33"
            fillOpacity="0.72"
            stroke="#475569"
            strokeOpacity="0.8"
            strokeDasharray="5 4"
          />
          <rect
            x="666"
            y="492"
            width="32"
            height="32"
            rx="9"
            fill="#334155"
            fillOpacity="0.4"
            stroke="#64748b"
            strokeOpacity="0.6"
          />
          <circle cx="682" cy="505" r="3.4" stroke="#94a3b8" strokeWidth="1.5" fill="none" />
          <path
            d="M676 517c1.4-4 4-6 6-6s4.6 2 6 6"
            stroke="#94a3b8"
            strokeWidth="1.5"
            strokeLinecap="round"
            fill="none"
          />
          <text x="756" y="510" textAnchor="middle" fill="#94a3b8">
            CRM
          </text>
          <text x="756" y="526" textAnchor="middle" fontSize="11" fill="#64748b">
            در مسیر توسعه
          </text>
        </g>
      </g>
    </svg>
  );
}
