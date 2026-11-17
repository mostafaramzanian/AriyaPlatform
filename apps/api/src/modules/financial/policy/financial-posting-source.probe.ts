/**
 * WP-FINANCIAL-CONFIGURATION-AND-POLICY-MANAGEMENT, CONTINUATION — THE FIRST SOURCE'S DERIVATION.
 *
 * WHAT PROBLEM THIS FILE ANSWERS
 * ------------------------------
 * `FINANCIAL_SOURCE_EVENTS` registers exactly one genuine event (`financial` / `CHECK_ISSUE` /
 * `ISSUED`) and the neutral dispatch port (`FinancialPostingDispatchRequest`) states exactly what a
 * source must hand to Accounting. Between those two, one artefact was missing: the function that
 * turns a DOCUMENT into that request. Without it, "no genuine source" is a sentence; with it, the
 * absence is a LIST OF NAMED FACTS, each owned by a named authority — the `D-*` items of
 * `docs/financial-erp/20-OWNER-DECISION-PACK-ACCOUNTING-POSTING-SOURCE.md`.
 *
 * THAT IS WHY EVERY REFUSAL HERE IS DATA RATHER THAN A COMMENT. A reviewer can execute this file
 * and read which fields of the request the source can state today, which it can state only
 * conditionally, and which it cannot state at all — and the suite asserts the exact set, so the day
 * an owner decision lands, the test that says "these facts are missing" changes visibly.
 *
 * WHY THE REQUEST TYPE IS THE NEUTRAL ONE, AND WHY THAT IS ENFORCED RATHER THAN PREFERRED
 * -------------------------------------------------------------------------------------
 * `FinancialPostingDispatchRequest` lives in the neutral bridge (`05` §7). This file imports it and
 * NOT Accounting's own `AccountingPostingRequest`, and that is not a style choice:
 * `src/architecture-boundaries.spec.ts` fails the build when a business module's import specifier
 * contains another business context's directory, and `modules/accounting/**` is one of the six
 * declared contexts. A probe that reached for the ledger's own type would therefore be an
 * architecture violation, and the neutral shape is the only lawful vocabulary a source may name.
 * The compiler then does the conformance work for free: the field matrix below is keyed by
 * `keyof FinancialPostingDispatchRequest`, so ADDING A FIELD TO THE PORT BREAKS THIS BUILD until
 * the new field is classified. A matrix that silently stopped covering the contract is the failure
 * mode this shape exists to prevent.
 *
 * WHAT THIS FILE DELIBERATELY DOES NOT DO
 * ---------------------------------------
 *   * It does not post, dispatch, enqueue or persist. Nothing here names a token, injects a port or
 *     writes an intent row; `FinancialPostingIntentService.registerAndDispatch` is the only caller
 *     that may, and it stays unauthorized (`G-3`).
 *   * It does not invent a register, an accounting rule or an exchange-rate authority. Those are
 *     the owner's (`D-01`…`D-06`); every one of them enters this file as an INPUT, and its absence
 *     is a typed refusal rather than a default.
 *   * It does not re-validate the neutral request. `FinancialPostingIntentService` already refuses a
 *     malformed one, and Accounting refuses an invalid posting with its own vocabulary (`C8`). What
 *     this file checks is the SOURCE'S OWN facts: that a document is in the posting-eligible state,
 *     that its amount has the scale the column actually holds, and that both sides are stated.
 */

import type {
  FinancialPostingDimension,
  FinancialPostingDispatchRequest,
  FinancialPostingLine,
} from '../../../bridges/financial-accounting-posting/financial-accounting-posting.port';
import { financialPostingIdempotencyKey } from '../posting-intent/financial-posting-intent.policy';
import {
  FINANCIAL_POLICY_DEPENDENCY,
  findFinancialSourceEvent,
  type FinancialSourceEvent,
} from './financial-policy';
import { isPolicyDay } from './financial-policy.resolution';
import { isZeroDecimal } from './financial-policy.validation';

/**
 * THE DERIVATION'S OWN REFUSALS — a CLOSED set, disjoint from `FINANCIAL_POLICY_ERROR`.
 *
 * WHY DISJOINT RATHER THAN APPENDED. `FINANCIAL_POLICY_ERROR` answers "is this candidate mapping
 * acceptable?" (a rule a tenant states). These codes answer "can this DOCUMENT be read as a request
 * at all?" (a fact about the source). A caller that merged the two could not tell a bad rule from a
 * missing fact, and the cure for the two is a different person's decision. The suite asserts the
 * disjointness, so appending one to the other fails loudly.
 */
export const FINANCIAL_POSTING_SOURCE_REFUSAL = {
  /** No book `(legalEntityId, framework)` — `finance_db` holds no legal-entity identity (`D-01`). */
  BOOK_UNRESOLVED: 'POLICY_POSTING_BOOK_UNRESOLVED',
  /** No business date: `CheckAllocation.checkDate` is NULL and no day was stated (`D-02`). */
  BUSINESS_DATE_UNRESOLVED: 'POLICY_POSTING_BUSINESS_DATE_UNRESOLVED',
  /** The stated day is not a real `YYYY-MM-DD` calendar day. */
  BUSINESS_DATE_INVALID: 'POLICY_POSTING_BUSINESS_DATE_INVALID',
  /** No register: the source names none and no default-register policy exists (`D-04`). */
  JOURNAL_UNRESOLVED: 'POLICY_POSTING_JOURNAL_UNRESOLVED',
  /** No account pair: the event→account rule cannot be stored (`§P§17-A`, `D-05`). */
  ACCOUNTS_UNRESOLVED: 'POLICY_POSTING_ACCOUNTS_UNRESOLVED',
  /** Both sides name the same chart identity: an entry that moves nothing is not a posting. */
  ACCOUNTS_IDENTICAL: 'POLICY_POSTING_ACCOUNTS_IDENTICAL',
  /** No allocation row, so the registered amount owner holds no value (`G-3`). */
  AMOUNT_ABSENT: 'POLICY_POSTING_AMOUNT_ABSENT',
  /** The amount is not a scale-0 integer, which is what `Decimal(18,0)` can hold. */
  AMOUNT_SCALE_INVALID: 'POLICY_POSTING_AMOUNT_SCALE_INVALID',
  /** The amount is zero: a zero-value journal entry is not a posting. */
  AMOUNT_ZERO: 'POLICY_POSTING_AMOUNT_ZERO',
  /** No rule version: a `SYSTEM` entry without provenance is refused by the ledger (`S8-DEF-1`). */
  RULE_VERSION_ABSENT: 'POLICY_POSTING_RULE_VERSION_ABSENT',
  /** No owner-ratified trigger state, so "eligible" is not yet a decidable fact (`D-03`). */
  TRIGGER_UNDECIDED: 'POLICY_POSTING_TRIGGER_UNDECIDED',
  /** The document holds a different ordinal than the trigger the owner named. */
  DOCUMENT_NOT_IN_TRIGGER_STATE: 'POLICY_POSTING_DOCUMENT_NOT_IN_TRIGGER_STATE',
  /** Not the REGISTERED state string — a second key would create a second entry (`D-03`). */
  SOURCE_STATE_NOT_REGISTERED: 'POLICY_POSTING_SOURCE_STATE_NOT_REGISTERED',
  /** The registered event is absent from the registry this runtime loaded. */
  EVENT_UNREGISTERED: 'POLICY_POSTING_EVENT_UNREGISTERED',
} as const;
export type FinancialPostingSourceRefusal =
  (typeof FINANCIAL_POSTING_SOURCE_REFUSAL)[keyof typeof FINANCIAL_POSTING_SOURCE_REFUSAL];

/** The one registered Financial event this probe derives. Read from the registry, never re-typed. */
export const FINANCIAL_POSTING_SOURCE_EVENT: FinancialSourceEvent = (() => {
  const event = findFinancialSourceEvent('financial', 'CHECK_ISSUE', 'ISSUED');
  if (!event) {
    throw new Error(
      'The registered source event `financial/CHECK_ISSUE/ISSUED` is absent from FINANCIAL_SOURCE_EVENTS.'
    );
  }
  return event;
})();

/** How the source can state one field of the request, as of TODAY. */
export const FINANCIAL_POSTING_SOURCE_FIELD_AVAILABILITY = [
  /** The source holds it and can state it without any new decision. */
  'AVAILABLE',
  /** The source holds it sometimes, or in a form the owner must ratify first. */
  'CONDITIONAL',
  /** The source cannot state it at all — no column, no rule and no identity exists. */
  'UNAVAILABLE',
] as const;
export type FinancialPostingSourceFieldAvailability =
  (typeof FINANCIAL_POSTING_SOURCE_FIELD_AVAILABILITY)[number];

/** One field of the neutral request, as the source can state it today. */
export interface FinancialPostingSourceFieldVerdict {
  /** The request's own field name — the port's, never a paraphrase. */
  readonly field: string;
  readonly availability: FinancialPostingSourceFieldAvailability;
  /** The column, rule or derivation that supplies it (or `none — …` when nothing does). */
  readonly origin: string;
  /** The refusal a derivation returns for this field when it is not `AVAILABLE`, else `null`. */
  readonly code: string | null;
  /** The owner-decision item that closes the gap (`D-01`…`D-10`), or `null`. */
  readonly decision: string | null;
  /** The Persian sentence a reviewer reads on the preview surface. */
  readonly note: string;
}

/**
 * EVERY FIELD OF THE NEUTRAL REQUEST, CLASSIFIED — and the classification is COMPILE-CHECKED.
 *
 * `Record<keyof FinancialPostingDispatchRequest, …>` is not decoration. It makes this file fail to
 * compile the moment the bridge's port gains a field, so a request shape can never outgrow the
 * matrix that explains which parts of it Financial can actually state. That is the difference
 * between a document that drifts and a document that breaks.
 */
const SOURCE_FIELD_VERDICTS: Record<
  keyof FinancialPostingDispatchRequest,
  FinancialPostingSourceFieldVerdict
> = {
  tenantId: {
    field: 'tenantId',
    availability: 'AVAILABLE',
    origin: '`CheckRequest.tenantId` — resolved from the authenticated actor, never a wire field',
    code: null,
    decision: null,
    note: 'از actor احرازشده خوانده میشود و کلید جداسازی هر خواندن است.',
  },
  bookRef: {
    field: 'bookRef',
    availability: 'UNAVAILABLE',
    origin:
      'none — `finance_db` holds NO legal-entity identity: `FinancialEntitySettings.legalName` is a ' +
      'VARCHAR(200) name, not an id, and `DR-02` places `LegalEntity` in `accounting`',
    code: FINANCIAL_POSTING_SOURCE_REFUSAL.BOOK_UNRESOLVED,
    decision: 'D-01',
    note: 'دفتر (شخصیت حقوقی × چارچوب) در Financial قابل بیان نیست؛ نه تصمیم فنی، بلکه فقدان هویت.',
  },
  businessDate: {
    field: 'businessDate',
    availability: 'CONDITIONAL',
    origin:
      '`CheckAllocation.checkDate` — a NULLABLE `Date` column: the row may hold no day at all',
    code: FINANCIAL_POSTING_SOURCE_REFUSAL.BUSINESS_DATE_UNRESOLVED,
    decision: 'D-02',
    note: 'تاریخ مؤثر سند ممکن است ثبت نشده باشد؛ قاعدهٔ تاریخگذاری باید توسط مالک اعلام شود.',
  },
  sourceContext: {
    field: 'sourceContext',
    availability: 'AVAILABLE',
    origin: "the registered event's `sourceContext` (`'financial'`)",
    code: null,
    decision: null,
    note: 'از دفتر رویدادهای ثبتشده خوانده میشود، نه از یک ثابت بازنویسیشده.',
  },
  sourceType: {
    field: 'sourceType',
    availability: 'AVAILABLE',
    origin: "the registered event's `sourceType` (`'CHECK_ISSUE'`)",
    code: null,
    decision: null,
    note: 'همان کلید ثبتشدهٔ رویداد؛ هیچ نوع سومی ساخته نمیشود.',
  },
  sourceDocumentId: {
    field: 'sourceDocumentId',
    availability: 'AVAILABLE',
    origin: '`CheckRequest.id` — the durable document identity',
    code: null,
    decision: null,
    note: 'شناسهٔ پایدار سند؛ همان چیزی که کلید یکتایی U-24 روی آن ساخته شده است.',
  },
  sourceState: {
    field: 'sourceState',
    availability: 'CONDITIONAL',
    origin:
      "the registered event's `sourceState` (`'ISSUED'`) — NOT one of `CHECK_REQUEST_STATUS_NAMES`: " +
      "the source's own vocabulary names ordinal 6 `ISSUANCE`, so the string and the ordinal must be " +
      'joined by an owner decision and then never changed',
    code: FINANCIAL_POSTING_SOURCE_REFUSAL.SOURCE_STATE_NOT_REGISTERED,
    decision: 'D-03',
    note: 'رشتهٔ وضعیت باید همان رشتهٔ ثبتشده بماند؛ تغییرش کلید تکراری میسازد و سند دوم ثبت میکند.',
  },
  idempotencyKey: {
    field: 'idempotencyKey',
    availability: 'AVAILABLE',
    origin:
      'derived by `financialPostingIdempotencyKey` — `<context>:<type>:<documentId>:<state>` (`CD-17`)',
    code: null,
    decision: null,
    note: 'مشتق میشود و در هیچ تلاش مجددی بازتولید نمیشود.',
  },
  journalId: {
    field: 'journalId',
    availability: 'UNAVAILABLE',
    origin:
      'none — no register catalogue is readable by Financial (`DR-03`) and no default-register policy ' +
      'is ratified; `accounting_journal` has no status column at all (`§P§17-C`)',
    code: FINANCIAL_POSTING_SOURCE_REFUSAL.JOURNAL_UNRESOLVED,
    decision: 'D-04',
    note: 'ثبت سامانهای باید دفتر روزنامه را نام ببرد و هیچ پیشفرضی حدس زده نمیشود.',
  },
  ruleVersion: {
    field: 'ruleVersion',
    availability: 'UNAVAILABLE',
    origin:
      'none — no `ACCOUNTING_RULES` version can be PUBLISHED today: `FinancialConfigurationScope` has ' +
      'no such member and no payload table exists (`§P§17-A`)',
    code: FINANCIAL_POSTING_SOURCE_REFUSAL.RULE_VERSION_ABSENT,
    decision: 'D-05',
    note: 'ورود SYSTEM بدون نسخهٔ قواعد با ACCOUNTING_PROVENANCE_MISSING رد میشود؛ حدس زدنش ممنوع است.',
  },
  lines: {
    field: 'lines',
    availability: 'UNAVAILABLE',
    origin:
      'none — the event→account rule has no storage (`§P§17-A`, `D-05`) and no dimension policy exists; ' +
      'the AMOUNT itself IS available (`CheckAllocation.checkAmount`, `Decimal(18,0)`)',
    code: FINANCIAL_POSTING_SOURCE_REFUSAL.ACCOUNTS_UNRESOLVED,
    decision: 'D-05',
    note: 'مبلغ از ردیف تخصیص خوانده میشود؛ اما حساب بدهکار/بستانکار و ابعاد قابل ذخیره نیستند.',
  },
  batchKey: {
    field: 'batchKey',
    availability: 'AVAILABLE',
    origin: 'derived from the document id when a batch is used — optional on the port',
    code: null,
    decision: null,
    note: 'اختیاری است؛ نبودش مانع پست نیست.',
  },
  correlationId: {
    field: 'correlationId',
    availability: 'AVAILABLE',
    origin:
      "the command's correlation, as the audit gateway already carries it — optional on the port",
    code: null,
    decision: null,
    note: 'اختیاری است و فقط برای ردیابی استفاده میشود.',
  },
};

/** The screen's order: identity, then the withheld facts, then the plumbing. */
const SOURCE_FIELD_ORDER: readonly (keyof FinancialPostingDispatchRequest)[] = [
  'tenantId',
  'bookRef',
  'businessDate',
  'sourceContext',
  'sourceType',
  'sourceDocumentId',
  'sourceState',
  'idempotencyKey',
  'journalId',
  'ruleVersion',
  'lines',
  'batchKey',
  'correlationId',
];

/** The matrix, in the screen's order. */
export const FINANCIAL_POSTING_SOURCE_FIELDS: readonly FinancialPostingSourceFieldVerdict[] =
  SOURCE_FIELD_ORDER.map((field) => SOURCE_FIELD_VERDICTS[field]);

/** The fields that are not `AVAILABLE` today — the refusal set of "is the source ready?". */
export const FINANCIAL_POSTING_SOURCE_BLOCKING_CODES: readonly string[] =
  FINANCIAL_POSTING_SOURCE_FIELDS.filter(
    (verdict) => verdict.availability !== 'AVAILABLE' && verdict.code !== null
  ).map((verdict) => verdict.code as string);

/**
 * WHAT A CHECK-REQUEST DOCUMENT ACTUALLY HOLDS, as the probe reads it.
 *
 * THE ALLOCATION IS A DISCRIMINATED ARM, NOT THREE NULLABLE FIELDS, and that is the point of the
 * shape. `CheckAllocation` is an OPTIONAL child of `CheckRequest`: a document in state 2
 * (`MANAGER_REVIEW`) has no allocation and therefore no amount — and a type that let a caller pass
 * `checkAmount: ''` for that case would make "no allocation" and "an empty amount" one fact. They
 * are two different refusals with two different owners.
 */
export type FinancialCheckIssueSnapshot = {
  readonly tenantId: string;
  readonly checkRequestId: string;
  /** The stage ordinal `CheckRequest.status` holds — the closed `{0..8, 50}` set. */
  readonly status: number;
} & (
  | {
      readonly allocation: {
        /** `CheckAllocation.checkAmount`, as a scale-0 decimal STRING — never a JavaScript number. */
        readonly checkAmount: string;
        /** `CheckAllocation.checkDate`, or `null`: the column is nullable in the schema. */
        readonly checkDate: string | null;
      };
    }
  | { readonly allocation: null }
);

/** The probe's answer for one document: the static matrix, narrowed by this row's own facts. */
export interface FinancialPostingSourceProbe {
  readonly event: FinancialSourceEvent;
  /** The catalogue dependency this probe is the EVIDENCE for — `GENUINE_SOURCE_ABSENT` (`G-3`). */
  readonly dependencyCode: string;
  /** Every field of the neutral request, classified as of today. Tenant-independent. */
  readonly fields: readonly FinancialPostingSourceFieldVerdict[];
  /**
   * The refusals THIS DOCUMENT adds on top of the matrix — computed, not asserted, so a document
   * with no allocation row reads differently from one whose amount is present.
   */
  readonly documentCodes: readonly string[];
  /** `false` while any field is withheld. Computed from the matrix, so it cannot be claimed away. */
  readonly producible: boolean;
  /** The exact refusal set of "can this source produce a request today?" — empty iff `producible`. */
  readonly blockingCodes: readonly string[];
}

/**
 * IS THE FIRST SOURCE ABLE TO PRODUCE A REQUEST TODAY? — the answer, derived rather than declared.
 *
 * `producible` is COMPUTED from the field matrix, so it cannot be flipped by editing a boolean: a
 * reviewer who wants `true` must first move four field verdicts, and the suite that asserts the
 * blocking set is what notices.
 */
export function probeFinancialCheckIssueSource(
  snapshot: FinancialCheckIssueSnapshot
): FinancialPostingSourceProbe {
  const documentCodes: string[] = [];
  if (snapshot.allocation === null) {
    documentCodes.push(FINANCIAL_POSTING_SOURCE_REFUSAL.AMOUNT_ABSENT);
  }
  // The matrix's blockers, plus whatever THIS document adds. A document-specific code never
  // replaces a static one: "no allocation here" is not an answer to "no register exists at all".
  const blockingCodes = [...FINANCIAL_POSTING_SOURCE_BLOCKING_CODES, ...documentCodes];
  return {
    event: FINANCIAL_POSTING_SOURCE_EVENT,
    dependencyCode: FINANCIAL_POLICY_DEPENDENCY.GENUINE_SOURCE_ABSENT,
    fields: FINANCIAL_POSTING_SOURCE_FIELDS,
    documentCodes,
    producible: blockingCodes.length === 0,
    blockingCodes,
  };
}

/** One fact the owner must supply before a request can exist. */
export interface FinancialPostingSourceGap {
  /** The refusal code — the same one the field matrix names for this field. */
  readonly code: string;
  /** The request field left unfilled. */
  readonly field: string;
  /** The owner-decision item that closes it (`D-01`…`D-10`). */
  readonly decision: string;
  /** One sentence, in the repository's test-facing English, saying what is absent. */
  readonly message: string;
}

/** The owner-supplied inputs plus the document, EVERY ONE of them explicit and nullable. */
export interface FinancialCheckIssueDerivationInput {
  readonly snapshot: FinancialCheckIssueSnapshot;
  /** `D-01` — the book. `null` is the honest value today, and it is not defaulted. */
  readonly bookRef: { readonly legalEntityId: string; readonly framework: string } | null;
  /** `D-02` — the day, when the allocation's own `checkDate` is NULL. */
  readonly businessDate: string | null;
  /** `D-04` — the register a `SYSTEM` posting enters. No default exists to fall back on. */
  readonly journalId: string | null;
  /** `D-05` — the two chart identities the event maps to. */
  readonly accounts: {
    readonly debitAccountIdentityId: string;
    readonly creditAccountIdentityId: string;
  } | null;
  /** `D-05` — the assignments each side carries; empty when the rule matrix needs none. */
  readonly dimensions?: {
    readonly debit?: readonly FinancialPostingDimension[];
    readonly credit?: readonly FinancialPostingDimension[];
  };
  /** `D-05` — the PUBLISHED configuration version the lines were derived from (`INV-L7`). */
  readonly ruleVersion: string | null;
  /** `D-03` — the state the owner ratified as the posting trigger, with its ordinal. */
  readonly trigger: { readonly ordinal: number; readonly state: string } | null;
  readonly batchKey?: string;
  readonly correlationId?: string;
}

/** The derivation's answer: a complete request, or the WHOLE list of facts still missing. */
export type FinancialCheckIssueDerivation =
  | { readonly ok: true; readonly request: FinancialPostingDispatchRequest }
  | { readonly ok: false; readonly gaps: readonly FinancialPostingSourceGap[] };

const gap = (
  code: string,
  field: string,
  decision: string,
  message: string
): FinancialPostingSourceGap => ({ code, field, decision, message });

/**
 * FROM THE DOCUMENT TO THE REQUEST — the function that will not need rewriting when decisions land.
 *
 * WHY IT REPORTS EVERY GAP RATHER THAN THE FIRST. The blocking facts belong to four different
 * authorities. A function that refused on the first one would turn four parallel decisions into
 * four sequential round trips, and the owner packet would have to be re-opened after every single
 * answer. So the answer is the COMPLETE list, and the surface can render it as one checklist.
 *
 * WHY NOTHING IS DEFAULTED. There is no fallback day, no fallback register, no fallback account and
 * no fallback rule version, and the reason is the same in all four cases: each one is a fact an
 * auditor reads the ledger to answer. A default would make this function succeed while producing an
 * entry nobody decided.
 */
export function deriveFinancialCheckIssueRequest(
  input: FinancialCheckIssueDerivationInput
): FinancialCheckIssueDerivation {
  const { snapshot } = input;
  const event = FINANCIAL_POSTING_SOURCE_EVENT;
  const gaps: FinancialPostingSourceGap[] = [];

  if (input.trigger === null) {
    gaps.push(
      gap(
        FINANCIAL_POSTING_SOURCE_REFUSAL.TRIGGER_UNDECIDED,
        'sourceState',
        'D-03',
        'No owner-ratified trigger state exists, so "this document is eligible" is not yet a decidable fact.'
      )
    );
  } else {
    if (input.trigger.state !== event.sourceState) {
      gaps.push(
        gap(
          FINANCIAL_POSTING_SOURCE_REFUSAL.SOURCE_STATE_NOT_REGISTERED,
          'sourceState',
          'D-03',
          `The trigger names state "${input.trigger.state}" but the registry states "${event.sourceState}": a different string derives a different idempotency key and would post the document twice.`
        )
      );
    }
    if (input.trigger.ordinal !== snapshot.status) {
      gaps.push(
        gap(
          FINANCIAL_POSTING_SOURCE_REFUSAL.DOCUMENT_NOT_IN_TRIGGER_STATE,
          'sourceState',
          'D-03',
          `The document holds stage ${snapshot.status}, not the trigger's ${input.trigger.ordinal}.`
        )
      );
    }
  }

  if (!input.bookRef || !input.bookRef.legalEntityId || !input.bookRef.framework) {
    gaps.push(
      gap(
        FINANCIAL_POSTING_SOURCE_REFUSAL.BOOK_UNRESOLVED,
        'bookRef',
        'D-01',
        'The book (legal entity x framework) is absent: finance_db holds no legal-entity identity to name.'
      )
    );
  }

  const businessDate = input.businessDate ?? snapshot.allocation?.checkDate ?? null;
  if (!businessDate) {
    gaps.push(
      gap(
        FINANCIAL_POSTING_SOURCE_REFUSAL.BUSINESS_DATE_UNRESOLVED,
        'businessDate',
        'D-02',
        'The allocation carries no check date and no business date was stated, so the day the posting belongs to is unknown.'
      )
    );
  } else if (!isPolicyDay(businessDate)) {
    gaps.push(
      gap(
        FINANCIAL_POSTING_SOURCE_REFUSAL.BUSINESS_DATE_INVALID,
        'businessDate',
        'D-02',
        `"${businessDate}" is not a real YYYY-MM-DD calendar day.`
      )
    );
  }

  if (!input.journalId) {
    gaps.push(
      gap(
        FINANCIAL_POSTING_SOURCE_REFUSAL.JOURNAL_UNRESOLVED,
        'journalId',
        'D-04',
        'No register is named: the source owns no register catalogue, and the port requires the posting to name one.'
      )
    );
  }

  if (
    !input.accounts ||
    !input.accounts.debitAccountIdentityId ||
    !input.accounts.creditAccountIdentityId
  ) {
    gaps.push(
      gap(
        FINANCIAL_POSTING_SOURCE_REFUSAL.ACCOUNTS_UNRESOLVED,
        'lines',
        'D-05',
        'The event->account rule states no account pair, and no table in finance_db can store one.'
      )
    );
  } else if (input.accounts.debitAccountIdentityId === input.accounts.creditAccountIdentityId) {
    gaps.push(
      gap(
        FINANCIAL_POSTING_SOURCE_REFUSAL.ACCOUNTS_IDENTICAL,
        'lines',
        'D-05',
        'Both sides name the same chart identity: an entry that moves nothing is not a posting.'
      )
    );
  }

  let amount: string | null = null;
  if (snapshot.allocation === null) {
    gaps.push(
      gap(
        FINANCIAL_POSTING_SOURCE_REFUSAL.AMOUNT_ABSENT,
        'lines',
        'D-06',
        'The document has no allocation row, so the registered amount owner (CheckAllocation.checkAmount) holds nothing.'
      )
    );
  } else {
    amount = snapshot.allocation.checkAmount;
    if (!/^[0-9]+$/.test(amount)) {
      gaps.push(
        gap(
          FINANCIAL_POSTING_SOURCE_REFUSAL.AMOUNT_SCALE_INVALID,
          'lines',
          'D-06',
          `"${amount}" is not a scale-0 integer, which is what the source column Decimal(18,0) can hold.`
        )
      );
      amount = null;
    } else if (isZeroDecimal(amount)) {
      gaps.push(
        gap(
          FINANCIAL_POSTING_SOURCE_REFUSAL.AMOUNT_ZERO,
          'lines',
          'D-06',
          'The allocation amount is zero: a zero-value journal entry is not a posting.'
        )
      );
      amount = null;
    }
  }

  if (!input.ruleVersion) {
    gaps.push(
      gap(
        FINANCIAL_POSTING_SOURCE_REFUSAL.RULE_VERSION_ABSENT,
        'ruleVersion',
        'D-05',
        'No PUBLISHED configuration version exists to name, and the ledger refuses a SYSTEM entry with no provenance (ACCOUNTING_PROVENANCE_MISSING).'
      )
    );
  }

  if (gaps.length > 0) {
    return { ok: false, gaps };
  }

  // Past this line every nullable input was proven present, so the narrowings below are facts the
  // gap checks above just established rather than assertions standing in for a missing check.
  const book = input.bookRef as NonNullable<FinancialCheckIssueDerivationInput['bookRef']>;
  const accounts = input.accounts as NonNullable<FinancialCheckIssueDerivationInput['accounts']>;
  const trigger = input.trigger as NonNullable<FinancialCheckIssueDerivationInput['trigger']>;
  const journalId = input.journalId as string;
  const ruleVersion = input.ruleVersion as string;

  const withDimensions = (
    dimensions: readonly FinancialPostingDimension[] | undefined
  ): { dimensions?: readonly FinancialPostingDimension[] } =>
    dimensions && dimensions.length > 0
      ? {
          dimensions: dimensions.map((dimension) => ({
            levelIdentityId: dimension.levelIdentityId,
            valueId: dimension.valueId,
            levelOrdinal: dimension.levelOrdinal,
          })),
        }
      : {};

  const lines: readonly FinancialPostingLine[] = [
    {
      accountIdentityId: accounts.debitAccountIdentityId,
      debit: amount as string,
      credit: '0',
      ...withDimensions(input.dimensions?.debit),
    },
    {
      accountIdentityId: accounts.creditAccountIdentityId,
      debit: '0',
      credit: amount as string,
      ...withDimensions(input.dimensions?.credit),
    },
  ];

  return {
    ok: true,
    request: {
      tenantId: snapshot.tenantId,
      bookRef: { legalEntityId: book.legalEntityId, framework: book.framework },
      businessDate: businessDate as string,
      sourceContext: event.sourceContext,
      sourceType: event.sourceType,
      sourceDocumentId: snapshot.checkRequestId,
      sourceState: trigger.state,
      idempotencyKey: financialPostingIdempotencyKey({
        sourceContext: event.sourceContext,
        sourceType: event.sourceType,
        sourceDocumentId: snapshot.checkRequestId,
        sourceState: trigger.state,
      }),
      journalId,
      ruleVersion,
      lines,
      ...(input.batchKey === undefined ? {} : { batchKey: input.batchKey }),
      ...(input.correlationId === undefined ? {} : { correlationId: input.correlationId }),
    },
  };
}
