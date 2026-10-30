import {
  COMMERCIAL_DOCUMENT_STATUSES,
  type CommercialDocumentStatus,
} from './commercial-document.constants';
import {
  ALLOWED_TRANSITIONS,
  LifecycleRefusal,
  assertTransition,
  canTransition,
  effectiveStatus,
  isEditable,
  isExpired,
  isTerminal,
} from './commercial-document.lifecycle';

/**
 * PHASE 8.4 §16 — DOMAIN TESTS: the lifecycle.
 *
 * THE MATRIX IS ASSERTED AGAINST A HAND-WRITTEN TABLE, not against `ALLOWED_TRANSITIONS` itself:
 * re-deriving the expectation from the implementation would make the suite agree with any bug. Every
 * one of the 64 ordered pairs of the eight states is walked, so a newly added edge cannot appear
 * without this file changing too.
 */

const AT = new Date('2026-10-30T00:00:00.000Z');
const FUTURE = new Date('2026-11-30T00:00:00.000Z');
const PAST = new Date('2026-10-01T00:00:00.000Z');

/** The edges this phase intends, written out. Any change here is a deliberate change of workflow. */
const INTENDED_EDGES: ReadonlyArray<[CommercialDocumentStatus, CommercialDocumentStatus]> = [
  ['DRAFT', 'PENDING_REVIEW'],
  ['DRAFT', 'CANCELLED'],
  ['PENDING_REVIEW', 'APPROVED'],
  ['PENDING_REVIEW', 'DRAFT'],
  ['PENDING_REVIEW', 'CANCELLED'],
  ['APPROVED', 'ISSUED'],
  ['APPROVED', 'CANCELLED'],
  ['APPROVED', 'EXPIRED'],
  ['ISSUED', 'ACCEPTED'],
  ['ISSUED', 'REJECTED'],
  ['ISSUED', 'EXPIRED'],
];

const edgeKey = (from: string, to: string) => `${from}->${to}`;
const INTENDED = new Set(INTENDED_EDGES.map(([from, to]) => edgeKey(from, to)));

describe('PHASE 8.4 lifecycle — the permitted edges', () => {
  it('permits exactly the intended edges, over all 64 ordered pairs of the eight states', () => {
    const wrong: string[] = [];

    for (const from of COMMERCIAL_DOCUMENT_STATUSES) {
      for (const to of COMMERCIAL_DOCUMENT_STATUSES) {
        const verdict = canTransition({ from, to, at: AT, validUntil: FUTURE });
        const intended = INTENDED.has(edgeKey(from, to));
        if (verdict.allowed !== intended) {
          wrong.push(`${edgeKey(from, to)} intended=${intended} got=${verdict.allowed}`);
        }
      }
    }

    expect(wrong).toEqual([]);
  });

  it('never permits a state to become itself', () => {
    for (const status of COMMERCIAL_DOCUMENT_STATUSES) {
      const verdict = canTransition({ from: status, to: status, at: AT, validUntil: FUTURE });
      expect(verdict).toMatchObject({ allowed: false, code: 'DOCUMENT_STATUS_UNCHANGED' });
    }
  });

  it('refuses an issued document a way back to editable, and any terminal state a way out', () => {
    // The two claims §5 turns on, asserted by name rather than inferred from the matrix.
    expect(canTransition({ from: 'ISSUED', to: 'DRAFT', at: AT, validUntil: FUTURE })).toMatchObject({
      allowed: false,
      code: 'DOCUMENT_TRANSITION_NOT_ALLOWED',
    });
    expect(canTransition({ from: 'ISSUED', to: 'PENDING_REVIEW', at: AT, validUntil: FUTURE })).toMatchObject(
      { allowed: false, code: 'DOCUMENT_TRANSITION_NOT_ALLOWED' },
    );

    for (const terminal of ['ACCEPTED', 'REJECTED', 'EXPIRED', 'CANCELLED'] as const) {
      expect(isTerminal(terminal)).toBe(true);
      expect(ALLOWED_TRANSITIONS[terminal]).toEqual([]);
      for (const to of COMMERCIAL_DOCUMENT_STATUSES) {
        if (to === terminal) continue;
        expect(canTransition({ from: terminal, to, at: AT, validUntil: FUTURE }).allowed).toBe(false);
      }
    }
  });

  it('refuses a status this system does not define', () => {
    const verdict = canTransition({
      from: 'DRAFT',
      to: 'PAID' as CommercialDocumentStatus,
      at: AT,
      validUntil: FUTURE,
    });
    expect(verdict).toMatchObject({ allowed: false, code: 'DOCUMENT_STATUS_UNKNOWN' });
  });

  it('edits exactly one state', () => {
    expect(COMMERCIAL_DOCUMENT_STATUSES.filter(isEditable)).toEqual(['DRAFT']);
    for (const status of COMMERCIAL_DOCUMENT_STATUSES) {
      expect(isEditable(status)).toBe(status === 'DRAFT');
    }
  });
});

describe('PHASE 8.4 lifecycle — validity and expiry', () => {
  it('refuses ISSUE and ACCEPT once the window has closed, and says which', () => {
    expect(canTransition({ from: 'APPROVED', to: 'ISSUED', at: AT, validUntil: PAST })).toEqual({
      allowed: false,
      code: 'DOCUMENT_EXPIRED',
      reason: 'This document expired before it could be issued; create a new version instead.',
    });
    expect(canTransition({ from: 'ISSUED', to: 'ACCEPTED', at: AT, validUntil: PAST })).toEqual({
      allowed: false,
      code: 'DOCUMENT_EXPIRED',
      reason: 'This document expired; it can no longer be accepted.',
    });
  });

  it('still permits cancelling or rejecting a lapsed document — a closed door is not a trap', () => {
    expect(canTransition({ from: 'APPROVED', to: 'CANCELLED', at: AT, validUntil: PAST }).allowed).toBe(true);
    expect(canTransition({ from: 'ISSUED', to: 'REJECTED', at: AT, validUntil: PAST }).allowed).toBe(true);
  });

  it('treats the closing instant as closed (a window is half-open)', () => {
    expect(isExpired(new Date(AT.getTime()), AT)).toBe(true);
    expect(isExpired(new Date(AT.getTime() + 1), AT)).toBe(false);
    expect(isExpired(null, AT)).toBe(false);
  });

  it('materialises expiry for the states that are offers, and only those', () => {
    expect(effectiveStatus('ISSUED', PAST, AT)).toBe('EXPIRED');
    expect(effectiveStatus('APPROVED', PAST, AT)).toBe('EXPIRED');
    expect(effectiveStatus('ISSUED', FUTURE, AT)).toBe('ISSUED');
    expect(effectiveStatus('APPROVED', FUTURE, AT)).toBe('APPROVED');
    // A working paper is not an offer: a lapsed draft is still a draft its author can edit.
    expect(effectiveStatus('DRAFT', PAST, AT)).toBe('DRAFT');
    expect(effectiveStatus('PENDING_REVIEW', PAST, AT)).toBe('PENDING_REVIEW');
    // A decision already taken is never overwritten by the clock.
    expect(effectiveStatus('ACCEPTED', PAST, AT)).toBe('ACCEPTED');
    expect(effectiveStatus('REJECTED', PAST, AT)).toBe('REJECTED');
    expect(effectiveStatus('CANCELLED', PAST, AT)).toBe('CANCELLED');
  });

  it('throws the same refusal it would have returned, with the transition attached', () => {
    let thrown: unknown;
    try {
      assertTransition({ from: 'ISSUED', to: 'DRAFT', at: AT, validUntil: FUTURE });
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(LifecycleRefusal);
    expect((thrown as LifecycleRefusal).code).toBe('DOCUMENT_TRANSITION_NOT_ALLOWED');
    expect((thrown as LifecycleRefusal).detail).toEqual({
      from: 'ISSUED',
      to: 'DRAFT',
      at: AT,
      validUntil: FUTURE,
    });
  });

  it('does not throw for a permitted transition', () => {
    expect(() => assertTransition({ from: 'DRAFT', to: 'PENDING_REVIEW', at: AT, validUntil: FUTURE })).not.toThrow();
  });
});
