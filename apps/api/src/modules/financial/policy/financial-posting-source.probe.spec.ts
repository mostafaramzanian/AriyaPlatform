import { readFileSync } from 'fs';
import { join } from 'path';

import {
  CHECK_REQUEST_STATUS,
  CHECK_REQUEST_STATUS_NAMES,
} from '../check-request/check-request-status';
import {
  FINANCIAL_POLICY_ERROR,
  FINANCIAL_POLICY_DEPENDENCY,
  FINANCIAL_SOURCE_EVENTS,
} from './financial-policy';
import { isPolicyDay } from './financial-policy.resolution';
import { addDecimal } from './financial-policy.validation';
import {
  FINANCIAL_POSTING_SOURCE_BLOCKING_CODES,
  FINANCIAL_POSTING_SOURCE_EVENT,
  FINANCIAL_POSTING_SOURCE_FIELDS,
  FINANCIAL_POSTING_SOURCE_FIELD_AVAILABILITY,
  FINANCIAL_POSTING_SOURCE_REFUSAL,
  deriveFinancialCheckIssueRequest,
  probeFinancialCheckIssueSource,
  type FinancialCheckIssueDerivationInput,
  type FinancialCheckIssueSnapshot,
} from './financial-posting-source.probe';

/**
 * THE FIRST SOURCE'S DERIVATION — WHAT IS PROVABLE WITHOUT A DECISION, AND WHAT IS NOT.
 *
 * These tests exist for two reasons, and the second is the one that matters.
 *
 * 1. They pin the DERIVATION: a complete set of owner inputs produces a request that balances
 *    exactly, carries the registered provenance triple, and states the scale the source column can
 *    actually hold. That is the "no rework after the decision" claim (`§P§17`, `D-01`…`D-06`) as a
 *    test rather than a promise.
 *
 * 2. They pin the ABSENCE. The suite asserts that the source CANNOT produce a request today, and it
 *    does so against the exact refusal set. An agent that wanted to make this feature look complete
 *    would have to edit the assertions, not just a flag — which is the difference between a status
 *    a reviewer can trust and a status somebody typed.
 *
 * The suite also re-reads its own file and proves it names no port token and imports no sibling
 * bounded context, because `src/architecture-boundaries.spec.ts` would otherwise be the only thing
 * standing between this module and a second writer of the ledger.
 */

/** A document that has everything the SOURCE can hold: an allocation with an amount and a day. */
const ISSUED_WITH_ALLOCATION: FinancialCheckIssueSnapshot = {
  tenantId: 'tenant-1',
  checkRequestId: '11111111-1111-4111-8111-111111111111',
  status: CHECK_REQUEST_STATUS.ISSUANCE,
  allocation: { checkAmount: '12500000', checkDate: '2026-11-13' },
};

/** The same document BEFORE the allocation stage: no child row, so no amount and no day. */
const REVIEW_WITHOUT_ALLOCATION: FinancialCheckIssueSnapshot = {
  tenantId: 'tenant-1',
  checkRequestId: '22222222-2222-4222-8222-222222222222',
  status: CHECK_REQUEST_STATUS.MANAGER_REVIEW,
  allocation: null,
};

/** The four owner inputs, supplied EXPLICITLY here and derivable nowhere in production yet. */
const OWNER_INPUTS: Omit<FinancialCheckIssueDerivationInput, 'snapshot'> = {
  bookRef: { legalEntityId: 'legal-entity-1', framework: 'IRAN_GAAP' },
  businessDate: null,
  journalId: '33333333-3333-4333-8333-333333333333',
  accounts: { debitAccountIdentityId: 'acct-payable', creditAccountIdentityId: 'acct-bank' },
  ruleVersion: 'acct-rules-1',
  trigger: { ordinal: CHECK_REQUEST_STATUS.ISSUANCE, state: 'ISSUED' },
};

const WITH_ALL_INPUTS: FinancialCheckIssueDerivationInput = {
  snapshot: ISSUED_WITH_ALLOCATION,
  ...OWNER_INPUTS,
};

/** The probe's own source, comment-stripped — the same reading the repository's guards use. */
const PROBE_SOURCE = readFileSync(join(__dirname, 'financial-posting-source.probe.ts'), 'utf8');
const PROBE_CODE = PROBE_SOURCE.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');

/** An exact decimal sum, or `null` when a value is not a decimal string — never a `number`. */
const sumOf = (values: readonly string[]): string | null =>
  values.reduce<string | null>(
    (total, value) => (total === null ? null : addDecimal(total, value)),
    '0'
  );

describe('WP-FINANCIAL-CONFIGURATION — the first source’s derivation contract', () => {
  describe('the registered event, and the state name that is NOT one of the source’s own', () => {
    it('reads the event from the registry rather than re-typing it', () => {
      expect(FINANCIAL_SOURCE_EVENTS).toHaveLength(1);
      expect(FINANCIAL_POSTING_SOURCE_EVENT).toBe(FINANCIAL_SOURCE_EVENTS[0]);
      expect({
        context: FINANCIAL_POSTING_SOURCE_EVENT.sourceContext,
        type: FINANCIAL_POSTING_SOURCE_EVENT.sourceType,
        state: FINANCIAL_POSTING_SOURCE_EVENT.sourceState,
      }).toEqual({ context: 'financial', type: 'CHECK_ISSUE', state: 'ISSUED' });
    });

    it('records that `ISSUED` is NOT a stage name, so the string↔ordinal join is a decision', () => {
      // The measured fact behind `D-03`. `ISSUED` is the registered posting state; the source's own
      // closed vocabulary calls ordinal 6 `ISSUANCE`. If this ever stops being true, the decision
      // item has already been answered somewhere else and this assertion must be revisited.
      expect(Object.values(CHECK_REQUEST_STATUS_NAMES)).not.toContain('ISSUED');
      expect(CHECK_REQUEST_STATUS_NAMES[CHECK_REQUEST_STATUS.ISSUANCE]).toBe('ISSUANCE');
      expect(CHECK_REQUEST_STATUS.ISSUANCE).toBe(6);
    });
  });

  describe('the field matrix — every field of the neutral request, classified once', () => {
    const byKey = (field: string): (typeof FINANCIAL_POSTING_SOURCE_FIELDS)[number] => {
      const found = FINANCIAL_POSTING_SOURCE_FIELDS.filter((verdict) => verdict.field === field);
      expect({ field, matches: found.length }).toEqual({ field, matches: 1 });
      return found[0];
    };

    it('classifies EVERY field of the request and no invented one', () => {
      // The port's fields are named here as the reviewer sees them. The COMPILE-time half of this
      // guarantee lives in the module (`Record<keyof FinancialPostingDispatchRequest, …>`): a field
      // added to the bridge's port fails the build there, and this expectation fails here.
      expect(FINANCIAL_POSTING_SOURCE_FIELDS.map((verdict) => verdict.field).sort()).toEqual(
        [
          'batchKey',
          'bookRef',
          'businessDate',
          'correlationId',
          'idempotencyKey',
          'journalId',
          'lines',
          'ruleVersion',
          'sourceContext',
          'sourceDocumentId',
          'sourceState',
          'sourceType',
          'tenantId',
        ].sort()
      );
    });

    it('states exactly which seven fields the source can supply today without a decision', () => {
      const available = FINANCIAL_POSTING_SOURCE_FIELDS.filter(
        (verdict) => verdict.availability === 'AVAILABLE'
      ).map((verdict) => verdict.field);
      expect(available.sort()).toEqual(
        [
          'batchKey',
          'correlationId',
          'idempotencyKey',
          'sourceContext',
          'sourceDocumentId',
          'sourceType',
          'tenantId',
        ].sort()
      );
    });

    it('names the two CONDITIONAL fields and the four the source cannot state at all', () => {
      const conditional = FINANCIAL_POSTING_SOURCE_FIELDS.filter(
        (verdict) => verdict.availability === 'CONDITIONAL'
      ).map((verdict) => verdict.field);
      const unavailable = FINANCIAL_POSTING_SOURCE_FIELDS.filter(
        (verdict) => verdict.availability === 'UNAVAILABLE'
      ).map((verdict) => verdict.field);
      expect(conditional.sort()).toEqual(['businessDate', 'sourceState']);
      expect(unavailable.sort()).toEqual(['bookRef', 'journalId', 'lines', 'ruleVersion']);
    });

    it('uses the closed availability vocabulary, and gives every withheld field a code and an item', () => {
      for (const verdict of FINANCIAL_POSTING_SOURCE_FIELDS) {
        expect(FINANCIAL_POSTING_SOURCE_FIELD_AVAILABILITY).toContain(verdict.availability);
        expect(verdict.origin.length).toBeGreaterThan(0);
        expect(verdict.note.length).toBeGreaterThan(0);
        if (verdict.availability === 'AVAILABLE') {
          expect({ field: verdict.field, code: verdict.code, decision: verdict.decision }).toEqual({
            field: verdict.field,
            code: null,
            decision: null,
          });
        } else {
          expect({ field: verdict.field, hasCode: verdict.code !== null }).toEqual({
            field: verdict.field,
            hasCode: true,
          });
          expect(verdict.decision).toMatch(/^D-\d{2}$/);
        }
      }
    });

    it('points each withheld field at a refusal the derivation actually returns', () => {
      const refusalCodes: string[] = Object.values(FINANCIAL_POSTING_SOURCE_REFUSAL);
      for (const verdict of FINANCIAL_POSTING_SOURCE_FIELDS) {
        if (verdict.code !== null) expect(refusalCodes).toContain(verdict.code);
      }
    });

    it('names the owning column for the one amount the source really holds', () => {
      expect(FINANCIAL_POSTING_SOURCE_EVENT.amountSource).toBe('PERSISTED_ALLOCATION_AMOUNT');
      expect(FINANCIAL_POSTING_SOURCE_EVENT.amountOwner).toBe('CheckAllocation.checkAmount');
      expect(byKey('lines').origin).toContain('CheckAllocation.checkAmount');
    });

    it('bases `bookRef` on a schema fact rather than an opinion', () => {
      // The refusal is not "nobody has configured it yet": `FinancialEntitySettings.legalName` is a
      // VARCHAR name and `DR-02` puts `LegalEntity` in `accounting`, so no column in `finance_db`
      // can carry the pair the port requires.
      expect(byKey('bookRef').availability).toBe('UNAVAILABLE');
      expect(byKey('bookRef').origin).toContain('legalName');
      expect(byKey('bookRef').origin).toContain('DR-02');
    });
  });

  describe('the refusals — a closed set, disjoint from the candidate-validation codes', () => {
    it('namespaces every code `POLICY_` and never collides with FINANCIAL_POLICY_ERROR', () => {
      const validationCodes = new Set<string>(Object.values(FINANCIAL_POLICY_ERROR));
      for (const code of Object.values(FINANCIAL_POSTING_SOURCE_REFUSAL)) {
        expect(code.startsWith('POLICY_')).toBe(true);
        expect(validationCodes.has(code)).toBe(false);
      }
      expect(new Set(Object.values(FINANCIAL_POSTING_SOURCE_REFUSAL)).size).toBe(
        Object.values(FINANCIAL_POSTING_SOURCE_REFUSAL).length
      );
    });
  });

  describe('the probe — the source cannot be called ready, and the reason is enumerated', () => {
    it('refuses to call the first source producible, and names every blocking code', () => {
      const probe = probeFinancialCheckIssueSource(ISSUED_WITH_ALLOCATION);
      expect(probe.producible).toBe(false);
      expect(probe.dependencyCode).toBe(FINANCIAL_POLICY_DEPENDENCY.GENUINE_SOURCE_ABSENT);
      expect([...probe.blockingCodes].sort()).toEqual(
        [
          FINANCIAL_POSTING_SOURCE_REFUSAL.BOOK_UNRESOLVED,
          FINANCIAL_POSTING_SOURCE_REFUSAL.BUSINESS_DATE_UNRESOLVED,
          FINANCIAL_POSTING_SOURCE_REFUSAL.ACCOUNTS_UNRESOLVED,
          FINANCIAL_POSTING_SOURCE_REFUSAL.JOURNAL_UNRESOLVED,
          FINANCIAL_POSTING_SOURCE_REFUSAL.RULE_VERSION_ABSENT,
          FINANCIAL_POSTING_SOURCE_REFUSAL.SOURCE_STATE_NOT_REGISTERED,
        ].sort()
      );
      expect(probe.documentCodes).toEqual([]);
    });

    it('adds the document-specific refusal when the allocation row does not exist yet', () => {
      const probe = probeFinancialCheckIssueSource(REVIEW_WITHOUT_ALLOCATION);
      expect(probe.documentCodes).toEqual([FINANCIAL_POSTING_SOURCE_REFUSAL.AMOUNT_ABSENT]);
      // A document-specific code never REPLACES a static one: "no allocation here" is not an answer
      // to "no register exists at all".
      for (const code of FINANCIAL_POSTING_SOURCE_BLOCKING_CODES) {
        expect(probe.blockingCodes).toContain(code);
      }
    });

    it('stays tenant-independent in its field matrix and tenant-specific in its document codes', () => {
      const probe = probeFinancialCheckIssueSource(ISSUED_WITH_ALLOCATION);
      expect(probe.fields).toBe(FINANCIAL_POSTING_SOURCE_FIELDS);
      expect(probe.event).toBe(FINANCIAL_POSTING_SOURCE_EVENT);
    });
  });
  describe('the derivation — a complete set of owner inputs, and the whole gap list otherwise', () => {
    it('derives a lawful request once all six owner inputs are stated', () => {
      const derived = deriveFinancialCheckIssueRequest(WITH_ALL_INPUTS);
      expect(derived.ok).toBe(true);
      if (!derived.ok) return;
      const request = derived.request;

      expect(request.tenantId).toBe('tenant-1');
      expect(request.bookRef).toEqual({ legalEntityId: 'legal-entity-1', framework: 'IRAN_GAAP' });
      expect(request.journalId).toBe('33333333-3333-4333-8333-333333333333');
      expect(request.ruleVersion).toBe('acct-rules-1');
      expect({
        context: request.sourceContext,
        type: request.sourceType,
        id: request.sourceDocumentId,
        state: request.sourceState,
      }).toEqual({
        context: 'financial',
        type: 'CHECK_ISSUE',
        id: '11111111-1111-4111-8111-111111111111',
        state: 'ISSUED',
      });
      expect(request.idempotencyKey).toBe(
        'financial:CHECK_ISSUE:11111111-1111-4111-8111-111111111111:ISSUED'
      );
    });

    it('falls back to the allocation’s own day when none is stated, and balances exactly', () => {
      const derived = deriveFinancialCheckIssueRequest(WITH_ALL_INPUTS);
      expect(derived.ok).toBe(true);
      if (!derived.ok) return;
      const { request } = derived;

      // `businessDate: null` above — the derivation used `CheckAllocation.checkDate`, as a DAY.
      expect(request.businessDate).toBe('2026-11-13');
      expect(request.lines).toHaveLength(2);
      const debits = sumOf(request.lines.map((line) => line.debit));
      const credits = sumOf(request.lines.map((line) => line.credit));
      expect(debits).not.toBeNull();
      expect(debits).toBe(credits);
      expect(debits).toBe('12500000');
      // Exactly one side of each line is non-zero: the shape Accounting's writer refuses otherwise.
      for (const line of request.lines) {
        expect(line.debit === '0' || line.credit === '0').toBe(true);
        expect(typeof line.debit).toBe('string');
        expect(typeof line.credit).toBe('string');
      }
      expect(request.lines[0].accountIdentityId).toBe('acct-payable');
      expect(request.lines[1].accountIdentityId).toBe('acct-bank');
    });

    it('lets an explicit day override the allocation’s own', () => {
      const derived = deriveFinancialCheckIssueRequest({
        ...WITH_ALL_INPUTS,
        businessDate: '2026-12-01',
      });
      expect(derived.ok).toBe(true);
      if (derived.ok) expect(derived.request.businessDate).toBe('2026-12-01');
    });

    it('reports EVERY missing fact at once rather than refusing on the first', () => {
      const derived = deriveFinancialCheckIssueRequest({
        snapshot: REVIEW_WITHOUT_ALLOCATION,
        bookRef: null,
        businessDate: null,
        journalId: null,
        accounts: null,
        ruleVersion: null,
        trigger: null,
      });
      expect(derived.ok).toBe(false);
      if (derived.ok) return;
      expect(derived.gaps.map((entry) => entry.code).sort()).toEqual(
        [
          FINANCIAL_POSTING_SOURCE_REFUSAL.TRIGGER_UNDECIDED,
          FINANCIAL_POSTING_SOURCE_REFUSAL.BOOK_UNRESOLVED,
          FINANCIAL_POSTING_SOURCE_REFUSAL.BUSINESS_DATE_UNRESOLVED,
          FINANCIAL_POSTING_SOURCE_REFUSAL.JOURNAL_UNRESOLVED,
          FINANCIAL_POSTING_SOURCE_REFUSAL.ACCOUNTS_UNRESOLVED,
          FINANCIAL_POSTING_SOURCE_REFUSAL.AMOUNT_ABSENT,
          FINANCIAL_POSTING_SOURCE_REFUSAL.RULE_VERSION_ABSENT,
        ].sort()
      );
      // Four different authorities appear in this one answer — which is why the owner packet exists
      // as a packet rather than as four sequential questions.
      expect(new Set(derived.gaps.map((entry) => entry.decision)).size).toBeGreaterThanOrEqual(4);
      for (const entry of derived.gaps) {
        expect(entry.message.length).toBeGreaterThan(20);
        expect(entry.field.length).toBeGreaterThan(0);
      }
    });
  });
  describe('the derivation — the refusals that keep the entry honest', () => {
    it('refuses a document that is not in the trigger’s stage', () => {
      const derived = deriveFinancialCheckIssueRequest({
        ...WITH_ALL_INPUTS,
        trigger: { ordinal: CHECK_REQUEST_STATUS.DELIVERY, state: 'ISSUED' },
      });
      expect(derived.ok).toBe(false);
      if (derived.ok) return;
      expect(derived.gaps.map((entry) => entry.code)).toEqual([
        FINANCIAL_POSTING_SOURCE_REFUSAL.DOCUMENT_NOT_IN_TRIGGER_STATE,
      ]);
    });

    it('refuses a state string that is not the registered one', () => {
      const derived = deriveFinancialCheckIssueRequest({
        ...WITH_ALL_INPUTS,
        trigger: { ordinal: CHECK_REQUEST_STATUS.ISSUANCE, state: 'ISSUANCE' },
      });
      expect(derived.ok).toBe(false);
      if (derived.ok) return;
      // The refusal the permanence warning rests on: a different string derives a DIFFERENT key, and
      // a different key is a second journal entry for one business fact.
      expect(derived.gaps.map((entry) => entry.code)).toEqual([
        FINANCIAL_POSTING_SOURCE_REFUSAL.SOURCE_STATE_NOT_REGISTERED,
      ]);
    });

    it('refuses a day JSON cannot round-trip, and the shared day predicate agrees', () => {
      const derived = deriveFinancialCheckIssueRequest({
        ...WITH_ALL_INPUTS,
        businessDate: '2025-02-30',
      });
      expect(derived.ok).toBe(false);
      if (!derived.ok) {
        expect(derived.gaps.map((entry) => entry.code)).toEqual([
          FINANCIAL_POSTING_SOURCE_REFUSAL.BUSINESS_DATE_INVALID,
        ]);
      }
      // The refusal is only correct if the predicate is: `Date.UTC` rolls 30 February forward to
      // 2 March, so a component comparison is what makes this false.
      expect(isPolicyDay('2025-02-30')).toBe(false);
      expect(isPolicyDay('2026-11-13')).toBe(true);
    });

    it('refuses an amount the source column cannot hold, and a zero amount', () => {
      const scaled = deriveFinancialCheckIssueRequest({
        ...WITH_ALL_INPUTS,
        snapshot: {
          ...ISSUED_WITH_ALLOCATION,
          allocation: { checkAmount: '12.5', checkDate: '2026-11-13' },
        },
      });
      expect(scaled.ok).toBe(false);
      if (!scaled.ok) {
        expect(scaled.gaps.map((entry) => entry.code)).toEqual([
          FINANCIAL_POSTING_SOURCE_REFUSAL.AMOUNT_SCALE_INVALID,
        ]);
      }

      const zero = deriveFinancialCheckIssueRequest({
        ...WITH_ALL_INPUTS,
        snapshot: {
          ...ISSUED_WITH_ALLOCATION,
          allocation: { checkAmount: '0', checkDate: '2026-11-13' },
        },
      });
      expect(zero.ok).toBe(false);
      if (!zero.ok) {
        expect(zero.gaps.map((entry) => entry.code)).toEqual([
          FINANCIAL_POSTING_SOURCE_REFUSAL.AMOUNT_ZERO,
        ]);
      }
    });

    it('refuses a document with no allocation even when every other input is present', () => {
      const derived = deriveFinancialCheckIssueRequest({
        ...WITH_ALL_INPUTS,
        snapshot: { ...REVIEW_WITHOUT_ALLOCATION, status: CHECK_REQUEST_STATUS.ISSUANCE },
      });
      expect(derived.ok).toBe(false);
      if (!derived.ok) {
        // TWO facts, not one: `CheckAllocation` owns BOTH the amount and the day, so a document with
        // no allocation row can state neither. An expectation of one code here would understate the
        // cost of the missing child row.
        expect(derived.gaps.map((entry) => entry.code)).toEqual([
          FINANCIAL_POSTING_SOURCE_REFUSAL.BUSINESS_DATE_UNRESOLVED,
          FINANCIAL_POSTING_SOURCE_REFUSAL.AMOUNT_ABSENT,
        ]);
      }
    });

    it('refuses an entry that moves nothing', () => {
      const derived = deriveFinancialCheckIssueRequest({
        ...WITH_ALL_INPUTS,
        accounts: { debitAccountIdentityId: 'acct-same', creditAccountIdentityId: 'acct-same' },
      });
      expect(derived.ok).toBe(false);
      if (!derived.ok) {
        expect(derived.gaps.map((entry) => entry.code)).toEqual([
          FINANCIAL_POSTING_SOURCE_REFUSAL.ACCOUNTS_IDENTICAL,
        ]);
      }
    });
  });
  describe('the derivation — purity, provenance and the boundaries of the file itself', () => {
    it('carries the dimension assignments the mapping supplies and omits the ones it does not', () => {
      const dimension = { levelIdentityId: 'level-1', valueId: 'value-1', levelOrdinal: 1 };
      const derived = deriveFinancialCheckIssueRequest({
        ...WITH_ALL_INPUTS,
        dimensions: { debit: [dimension] },
      });
      expect(derived.ok).toBe(true);
      if (!derived.ok) return;
      expect(derived.request.lines[0].dimensions).toEqual([dimension]);
      expect(derived.request.lines[1].dimensions).toBeUndefined();
    });

    it('carries the optional correlation values only when they are stated', () => {
      const without = deriveFinancialCheckIssueRequest(WITH_ALL_INPUTS);
      const withValues = deriveFinancialCheckIssueRequest({
        ...WITH_ALL_INPUTS,
        batchKey: 'batch-1',
        correlationId: 'corr-1',
      });
      expect(without.ok && withValues.ok).toBe(true);
      if (!without.ok || !withValues.ok) return;
      expect(without.request.batchKey).toBeUndefined();
      expect(without.request.correlationId).toBeUndefined();
      expect(withValues.request.batchKey).toBe('batch-1');
      expect(withValues.request.correlationId).toBe('corr-1');
      // The key never moves because a trace value was added.
      expect(withValues.request.idempotencyKey).toBe(without.request.idempotencyKey);
    });

    it('is pure: the same input yields the same request and is never mutated', () => {
      const input = JSON.parse(
        JSON.stringify(WITH_ALL_INPUTS)
      ) as FinancialCheckIssueDerivationInput;
      const frozen = JSON.stringify(input);
      const first = deriveFinancialCheckIssueRequest(input);
      const second = deriveFinancialCheckIssueRequest(input);
      expect(first).toEqual(second);
      expect(JSON.stringify(input)).toBe(frozen);
    });

    it('never defaults a register, a day, an account or a rule version', () => {
      // One field at a time, always against an otherwise complete input: a default anywhere in the
      // derivation would show up here as `ok: true`.
      const removals: readonly [keyof FinancialCheckIssueDerivationInput, string][] = [
        ['bookRef', FINANCIAL_POSTING_SOURCE_REFUSAL.BOOK_UNRESOLVED],
        ['journalId', FINANCIAL_POSTING_SOURCE_REFUSAL.JOURNAL_UNRESOLVED],
        ['accounts', FINANCIAL_POSTING_SOURCE_REFUSAL.ACCOUNTS_UNRESOLVED],
        ['ruleVersion', FINANCIAL_POSTING_SOURCE_REFUSAL.RULE_VERSION_ABSENT],
        ['trigger', FINANCIAL_POSTING_SOURCE_REFUSAL.TRIGGER_UNDECIDED],
      ];
      for (const [field, code] of removals) {
        const derived = deriveFinancialCheckIssueRequest({
          ...WITH_ALL_INPUTS,
          [field]: null,
        } as FinancialCheckIssueDerivationInput);
        expect({ field, ok: derived.ok }).toEqual({ field, ok: false });
        if (!derived.ok) expect(derived.gaps.map((entry) => entry.code)).toContain(code);
      }

      const noDay = deriveFinancialCheckIssueRequest({
        ...WITH_ALL_INPUTS,
        snapshot: {
          ...ISSUED_WITH_ALLOCATION,
          allocation: { checkAmount: '12500000', checkDate: null },
        },
      });
      expect(noDay.ok).toBe(false);
      if (!noDay.ok) {
        expect(noDay.gaps.map((entry) => entry.code)).toEqual([
          FINANCIAL_POSTING_SOURCE_REFUSAL.BUSINESS_DATE_UNRESOLVED,
        ]);
      }
    });

    it('names no posting-port token, so a consumer count cannot move by accident', () => {
      expect(PROBE_CODE).not.toContain('ACCOUNTING_POSTING_PORT');
    });

    it('imports no sibling bounded context, which is what architecture-boundaries enforces', () => {
      const specifiers = [...PROBE_SOURCE.matchAll(/from\s+'([^']+)'/g)].map((match) => match[1]);
      expect(specifiers.length).toBeGreaterThan(0);
      for (const specifier of specifiers) {
        expect({ specifier, crosses: /\/accounting\//.test(specifier) }).toEqual({
          specifier,
          crosses: false,
        });
      }
      // The one cross-context vocabulary it does read is the NEUTRAL bridge port, and reading it is
      // the point: a source states its durable request in its own context's words.
      expect(
        specifiers.some((specifier) => specifier.includes('financial-accounting-posting.port'))
      ).toBe(true);
    });
  });
});
