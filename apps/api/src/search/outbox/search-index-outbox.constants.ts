/**
 * PHASE SEARCH-15: every tunable number of the transactional outbox and its relay.
 *
 * Same discipline as `search.constants.ts`: no bare numeric literal appears in the relay's
 * claim/backoff/sweep code, and every value carries the reason for its magnitude. Tunable at
 * runtime through the named env overrides so an operator can slow or stop the relay without a
 * redeploy (the overrides are read once, at construction).
 */

/**
 * The tick cadence of the relay. 2s — the freshness contract is "visible in search within
 * 10 seconds of commit", and a tick every 2s leaves eight full ticks of headroom for a
 * claim round-trip, an apply round-trip and one retry inside the same ten seconds.
 * Overridable via `SEARCH_OUTBOX_RELAY_INTERVAL_MS`.
 */
export const SEARCH_OUTBOX_RELAY_INTERVAL_MS = 2_000;

/**
 * How many due rows one tick claims. 25 — enough to drain a busy tenant burst in one tick,
 * small enough that the whole batch applies well inside the lease even when every row needs
 * an embedding round-trip. Overridable via `SEARCH_OUTBOX_BATCH_SIZE`.
 */
export const SEARCH_OUTBOX_BATCH_SIZE = 25;

/**
 * The claim lease: `nextAt = now + lease` while an instance holds a row. 60s — the apply
 * path re-projects ONE row but may call the embedding provider, and a slow provider call must
 * not let a second instance steal and duplicate the row mid-apply. The lease is deliberately
 * generous because the worst case of an expired lease is a duplicate idempotent apply, not a
 * lost event — and a crashed instance's rows become due again after the lease without any
 * manual intervention. Overridable via `SEARCH_OUTBOX_LEASE_MS`.
 */
export const SEARCH_OUTBOX_LEASE_MS = 60_000;

/**
 * Consecutive failures before a row parks as FAILED. 10 — with the backoff schedule below
 * that is roughly five minutes of retries, long enough to ride out a database restart or a
 * provider outage and short enough that a genuinely broken apply stops burning attempts.
 * Parked rows are revived by a NEW business event on the same entity (the enqueue upsert
 * resets `attempts`) and by the reconciliation sweep. Overridable via
 * `SEARCH_OUTBOX_MAX_ATTEMPTS`.
 */
export const SEARCH_OUTBOX_MAX_ATTEMPTS = 10;

/**
 * Linear-at-first backoff: `base * 2^(attempt-1)` capped at `BACKOFF_MAX`. 2s base matches
 * the tick cadence (the first retry lands on the next tick), 5min cap means the twelfth
 * arithmetic step stops mattering. Overridable via `SEARCH_OUTBOX_BACKOFF_BASE_MS` and
 * `SEARCH_OUTBOX_BACKOFF_MAX_MS`.
 */
export const SEARCH_OUTBOX_BACKOFF_BASE_MS = 2_000;
export const SEARCH_OUTBOX_BACKOFF_MAX_MS = 300_000;

/**
 * The reconciliation sweep's cadence. 30min — the sweep is a BACKSTOP for rows that bypassed
 * the hooks (cascade deletes, unhooked writers), not the freshness mechanism itself, so it is
 * allowed to be slow. Overridable via `SEARCH_OUTBOX_SWEEP_INTERVAL_MS`.
 */
export const SEARCH_OUTBOX_SWEEP_INTERVAL_MS = 1_800_000;

/**
 * How many rows (pass 1) or documents (pass 2) one sweep examines PER SOURCE. 200 — the
 * indexer's own batch size, so a sweep costs the same bounded page the rebuild already pays.
 * Overridable via `SEARCH_OUTBOX_SWEEP_BATCH_SIZE`.
 */
export const SEARCH_OUTBOX_SWEEP_BATCH_SIZE = 200;

/** Reads a positive integer env override, falling back for absent or nonsensical values. */
export function searchOutboxEnvInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/**
 * The relay's on/off switch. Enabled by default; `SEARCH_OUTBOX_RELAY_ENABLED=false` stops
 * the timers (used by tests that drive `tick()`/`sweep()` directly and by maintenance
 * windows). There is deliberately no "enqueue off" switch: enqueueing is a transaction-local
 * write that costs one upsert and cannot be disabled without silently losing freshness.
 */
export function searchOutboxRelayEnabled(): boolean {
  return process.env.SEARCH_OUTBOX_RELAY_ENABLED !== 'false';
}