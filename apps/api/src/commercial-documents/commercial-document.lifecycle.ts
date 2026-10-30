import {
  COMMERCIAL_DOCUMENT_STATUSES,
  type CommercialDocumentStatus,
} from './commercial-document.constants';
import type { CommercialDocumentErrorCode } from './commercial-document.errors';

/**
 * PHASE 8.4 §5: the lifecycle, as ONE table and two pure questions.
 *
 * WHY IT IS A PURE FILE. The phase's central claims are "an issued document must not be silently
 * edited" and "only an eligible approved document may be issued". A claim like that is only as strong
 * as the number of places that can contradict it, so the permitted edges live here as DATA, every
 * writer asks `canTransition`, and the spec walks the whole matrix — including the edges that must
 * NOT exist (an issued document going back to `DRAFT`, an `ACCEPTED` document being rewritten) —
 * rather than trusting a service that happens to call the right method.
 *
 * WHERE THIS FILE STOPS. It answers "is this edge permitted" and "is that document still valid". It
 * does NOT answer "may THIS USER do it": authorization is a guard plus a permission check in the
 * service, so that a lifecycle rule can never be loosened by a role change. §11 of the phase prompt
 * asks for exactly that split — validate the transition server-side, and authorize separately.
 */

/** The permitted edges. Anything not listed here is refused, including "the same state". */
export const ALLOWED_TRANSITIONS: Record<
  CommercialDocumentStatus,
  readonly CommercialDocumentStatus[]
> = {
  // A draft is the only state its author owns. It may be submitted, or abandoned.
  DRAFT: ['PENDING_REVIEW', 'CANCELLED'],
  // A submitted draft needs a decision. Returning it to DRAFT is a REVIEW outcome, not a silent edit.
  PENDING_REVIEW: ['APPROVED', 'DRAFT', 'CANCELLED'],
  // Only an approved document may be issued. An approval that ran out of validity expires.
  APPROVED: ['ISSUED', 'CANCELLED', 'EXPIRED'],
  // An ISSUED document is a commitment: the customer decides it, or time runs it out. It can NOT be
  // edited and can NOT return to DRAFT — a change is a NEW version (§5, `supersedesDocumentId`).
  ISSUED: ['ACCEPTED', 'REJECTED', 'EXPIRED'],
  ACCEPTED: [],
  REJECTED: [],
  EXPIRED: [],
  CANCELLED: [],
};

/** The states a human may edit in place: exactly one, and the history of the others is append-only. */
export function isEditable(status: CommercialDocumentStatus): boolean {
  return status === 'DRAFT';
}

/** A state with no outgoing edges. Reaching one is final for THIS document (a new version is new). */
export function isTerminal(status: CommercialDocumentStatus): boolean {
  return ALLOWED_TRANSITIONS[status].length === 0;
}

/** Does `validUntil` say this document has run out, at `at`? A null window never expires. */
export function isExpired(validUntil: Date | null, at: Date): boolean {
  return validUntil !== null && validUntil.getTime() <= at.getTime();
}

/**
 * The status a READER should see, which is not always the status stored.
 *
 * AN UNMATERIALISED EXPIRY IS STILL AN EXPIRY. A document whose validity ended yesterday but whose row
 * still says `ISSUED` must not read as an open offer merely because no scheduled job has run it
 * through. The stored status is a fact about the workflow's last step; this function is what makes
 * "expired" true at the moment it becomes true, and it is applied on every read.
 *
 * IT APPLIES ONLY WHERE AN OFFER EXISTS. `DRAFT` and `PENDING_REVIEW` are a *working paper*, not an
 * offer: their validity date is a plan for the document (and a lapsed one refuses issuance through
 * `canTransition`), but reporting a draft as `EXPIRED` would tell a reader the workflow had ended when
 * the author can still edit it. The states that CAN lapse are `APPROVED` and `ISSUED`.
 */
const OFFER_STATES: readonly CommercialDocumentStatus[] = ['APPROVED', 'ISSUED'];

export function effectiveStatus(
  stored: CommercialDocumentStatus,
  validUntil: Date | null,
  at: Date,
): CommercialDocumentStatus {
  if (stored === 'EXPIRED' || isTerminal(stored) || !OFFER_STATES.includes(stored)) return stored;
  return isExpired(validUntil, at) ? 'EXPIRED' : stored;
}

export interface TransitionInput {
  from: CommercialDocumentStatus;
  to: CommercialDocumentStatus;
  /** When the transition is being attempted. */
  at: Date;
  /** The document's validity end, if it has one. */
  validUntil: Date | null;
}

export interface TransitionVerdict {
  allowed: boolean;
  /** Machine-readable refusal, for the HTTP mapping and the tests. `null` when allowed. */
  code: CommercialDocumentErrorCode | null;
  reason: string | null;
}

const ALLOWED: TransitionVerdict = { allowed: true, code: null, reason: null };

/**
 * The one question every writer asks. It is deliberately *stricter* than the edge table: an edge that
 * IS in the table can still be refused by validity, so `APPROVED -> ISSUED` on a lapsed document is
 * refused here rather than by a caller remembering to check a date first.
 */
export function canTransition(input: TransitionInput): TransitionVerdict {
  const { from, to, at, validUntil } = input;

  if (!COMMERCIAL_DOCUMENT_STATUSES.includes(to)) {
    return {
      allowed: false,
      code: 'DOCUMENT_STATUS_UNKNOWN',
      reason: `${to} is not a status this system defines.`,
    };
  }

  if (from === to) {
    return {
      allowed: false,
      code: 'DOCUMENT_STATUS_UNCHANGED',
      reason: `The document is already ${from}.`,
    };
  }

  if (!ALLOWED_TRANSITIONS[from].includes(to)) {
    return {
      allowed: false,
      code: 'DOCUMENT_TRANSITION_NOT_ALLOWED',
      reason: `A ${from} document cannot become ${to}.`,
    };
  }

  // VALIDITY IS ASKED LAST, so an illegal edge is reported as an illegal edge rather than as an
  // expiry. A caller fixing a request deserves the real reason.
  if ((to === 'ISSUED' || to === 'ACCEPTED') && isExpired(validUntil, at)) {
    return {
      allowed: false,
      code: 'DOCUMENT_EXPIRED',
      reason:
        to === 'ISSUED'
          ? 'This document expired before it could be issued; create a new version instead.'
          : 'This document expired; it can no longer be accepted.',
    };
  }

  return ALLOWED;
}

/** `canTransition`, as a refusal instead of a verdict, for callers that must not continue. */
export function assertTransition(input: TransitionInput): void {
  const verdict = canTransition(input);
  if (!verdict.allowed) {
    throw new LifecycleRefusal(verdict.code as CommercialDocumentErrorCode, verdict.reason as string, input);
  }
}

/**
 * The refusal type. Declared here (not in `errors.ts`) so the dependency runs one way —
 * lifecycle → errors — and so a service can catch THIS class specifically: a lifecycle refusal is
 * about the document's state, while a validation failure is about the request.
 */
export class LifecycleRefusal extends Error {
  constructor(
    readonly code: CommercialDocumentErrorCode,
    message: string,
    readonly detail: TransitionInput,
  ) {
    super(message);
    this.name = 'LifecycleRefusal';
  }
}

