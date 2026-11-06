import type { SearchSourceType } from '../generated/core-client';
import { RESULT_IDENTITY_SCORE_EPSILON } from './search.constants';
import type { SearchResultDto } from './search.types';
import {
  collapseAggregatedEntries,
  composeDistinctSubjects,
  platformIdentityRepresentation,
  type ComposableResult,
} from './search-composition';
import {
  SEARCH_RESULT_IDENTITY_PERSON_ACCOUNT,
  deriveSearchResultIdentity,
} from '../platform/search-source/result-identity';
import type { SearchSourceIdentityRepresentation } from '../platform/search-source/search-source.contract';

/**
 * PHASE HR-SEARCH-5: the RESULT COMPOSITION stage, pinned on its own.
 *
 * WHAT IS BEING PINNED, AND WHY IT CAN BE PINNED AT ALL. The function under test is PURE: a list of
 * authorized results, with their internal identities and declared roles, in and one list out. So every one
 * of the phase's promises is asserted HERE, as a decision, rather than inferred from an end-to-end run:
 * which card survives a duplicate, that a MORE RELEVANT card is never displaced by a role declaration, that
 * an ambiguous link deduplicates nothing, and that a result claiming no identity is never touched.
 *
 * WHAT THIS FILE CANNOT PROVE: that a real search produces those inputs. That is the e2e suite's job — this
 * one pins the POLICY, exhaustively and in isolation.
 */

/** One authorized result, in the exact DTO shape the API serializes. */
function result(
  sourceType: SearchSourceType,
  sourceId: string,
  score: number,
  sourceKey?: string
): SearchResultDto {
  return {
    sourceType,
    ...(sourceKey ? { sourceKey } : {}),
    sourceId,
    title: `${sourceType} ${sourceId}`,
    snippet: 'متن',
    highlights: [],
    score,
    matchedBy: { lexical: true, semantic: false },
    timestamp: new Date('2026-08-03T08:12:00.000Z'),
    navigation: { href: `/home/${sourceType}/${sourceId}` },
  };
}

/** The token both sides derive for one account, built the way each side builds it. */
const token = (subjectId: string, tenantId = 'tenant-a') =>
  deriveSearchResultIdentity(SEARCH_RESULT_IDENTITY_PERSON_ACCOUNT, tenantId, subjectId);

function entry(
  dto: SearchResultDto,
  identity: ComposableResult['identity'],
  representation: SearchSourceIdentityRepresentation | null = null
): ComposableResult {
  return { result: dto, identity, representation };
}

describe('composeDistinctSubjects — one card per subject, and never a merge of anything else', () => {
  it('leaves a result that claims NO identity completely alone', () => {
    // The same score, two sources, nothing declared: they are two results, not one subject.
    const left = entry(result('TICKET', 't-1', 0.8), null);
    const right = entry(result('USER', 'u-1', 0.8), null);

    const composed = composeDistinctSubjects([left, right]);

    expect(composed.results).toEqual([left.result, right.result]);
    expect(composed.removed).toBe(0);
    expect(composed.ambiguousGroups).toBe(0);
  });

  it('leaves a GROUP OF ONE alone — the phase changes nothing when nothing matches', () => {
    const only = entry(result('EXTERNAL', 'emp-1', 0.9, 'hr.employee-directory'), token('acct-a'));

    const composed = composeDistinctSubjects([only]);

    expect(composed.results).toEqual([only.result]);
    expect(composed.removed).toBe(0);
  });

  it('keeps ONE card for two sources that present the same subject', () => {
    const account = entry(result('USER', 'u-1', 0.6), token('acct-a'), 'ACCOUNT');
    const record = entry(
      result('EXTERNAL', 'emp-1', 0.9, 'hr.employee-directory'),
      token('acct-a'),
      'RECORD'
    );

    const composed = composeDistinctSubjects([record, account]);

    expect(composed.results).toEqual([record.result]);
    expect(composed.removed).toBe(1);
  });

  it('lets RELEVANCE decide first: a better card is never displaced by a role declaration', () => {
    // The ACCOUNT card is decisively more relevant, and the RECORD declaration must not override that.
    const account = entry(result('USER', 'u-1', 0.9), token('acct-a'), 'ACCOUNT');
    const record = entry(
      result('EXTERNAL', 'emp-1', 0.4, 'hr.employee-directory'),
      token('acct-a'),
      'RECORD'
    );

    const composed = composeDistinctSubjects([account, record]);

    expect(composed.removed).toBe(1);
    expect(composed.results[0].sourceId).toBe('u-1');
  });

  it('uses the declared role ONLY inside the identity-tie epsilon', () => {
    const nearer = 0.5;
    const farther = 0.9;

    expect(Math.abs(nearer - farther)).toBeGreaterThan(RESULT_IDENTITY_SCORE_EPSILON);
    // Outside the epsilon the RECORD's advantage is irrelevant: the higher score wins.
    const composed = composeDistinctSubjects([
      entry(result('USER', 'u-1', farther), token('acct-a'), 'ACCOUNT'),
      entry(
        result('EXTERNAL', 'emp-1', nearer, 'hr.employee-directory'),
        token('acct-a'),
        'RECORD'
      ),
    ]);

    expect(composed.results[0].sourceId).toBe('u-1');
  });

  /**
   * The helpers below build a matched pair whose scores differ by LESS than the epsilon, so the declared
   * role is the only thing left that can decide. `record` is this phase's HR side; `other` stands in for
   * any second source, so the assertions are about the POLICY and not about one module.
   */
  const tied = (
    recordRole: SearchSourceIdentityRepresentation | null,
    otherRole: SearchSourceIdentityRepresentation | null,
    recordScore = 0.5,
    otherScore = recordScore + RESULT_IDENTITY_SCORE_EPSILON / 2
  ): readonly ComposableResult[] => [
    entry(
      result('EXTERNAL', 'emp-1', recordScore, 'hr.employee-directory'),
      token('acct-a'),
      recordRole
    ),
    entry(result('USER', 'u-1', otherScore), token('acct-a'), otherRole),
  ];

  it('prefers RECORD over ACCOUNT inside the identity-tie epsilon', () => {
    const composed = composeDistinctSubjects(tied('RECORD', 'ACCOUNT'));

    expect(composed.removed).toBe(1);
    expect(composed.results[0].sourceId).toBe('emp-1');
  });

  it('prefers a DECLARED role over NO OPINION inside the epsilon, whichever side declares it', () => {
    const declaredRecord = composeDistinctSubjects(tied('RECORD', null));
    expect(declaredRecord.results[0].sourceId).toBe('emp-1');

    const declaredAccount = composeDistinctSubjects(tied(null, 'ACCOUNT'));
    expect(declaredAccount.results[0].sourceId).toBe('u-1');
  });

  it('breaks a tie between two NO-OPINION sources DETERMINISTICALLY, on identifiers only', () => {
    // Something must decide, and the choice is deliberately arbitrary — what matters is that it is STABLE
    // and that it reads identifiers (source, id) rather than content the query could steer.
    const first = composeDistinctSubjects(tied(null, null));
    const second = composeDistinctSubjects(tied(null, null));
    const reversed = composeDistinctSubjects([...tied(null, null)].reverse());

    expect(first.results[0].sourceId).toBe(second.results[0].sourceId);
    expect(first.results[0].sourceId).toBe(reversed.results[0].sourceId);
  });

  it('removes NOTHING from an AMBIGUOUS group, and counts it', () => {
    // One source contributing TWO cards to the same identity means the link is not one-to-one in the data
    // — an account on two personnel records, say. Collapsing them would destroy one of them arbitrarily,
    // and one-to-many is one-to-many whether counting subjects or records, so nothing is collapsed.
    const composed = composeDistinctSubjects([
      entry(result('EXTERNAL', 'emp-1', 0.7, 'hr.employee-directory'), token('acct-a'), 'RECORD'),
      entry(result('EXTERNAL', 'emp-2', 0.6, 'hr.employee-directory'), token('acct-a'), 'RECORD'),
      entry(result('USER', 'u-1', 0.5), token('acct-a'), 'ACCOUNT'),
    ]);

    expect(composed.removed).toBe(0);
    expect(composed.ambiguousGroups).toBe(1);
    expect(composed.results).toHaveLength(3);
  });

  it('merges NOTHING across two DIFFERENT identities', () => {
    const composed = composeDistinctSubjects([
      entry(result('EXTERNAL', 'emp-1', 0.7, 'hr.employee-directory'), token('acct-a'), 'RECORD'),
      entry(result('USER', 'u-1', 0.7), token('acct-b'), 'ACCOUNT'),
    ]);

    expect(composed.removed).toBe(0);
    expect(composed.results).toHaveLength(2);
  });

  it('treats the SAME account in another TENANT as a different subject', () => {
    // Tenant scoping is inside the digest, so this cannot be forgotten at the call site.
    const composed = composeDistinctSubjects([
      entry(result('EXTERNAL', 'emp-1', 0.7, 'hr.employee-directory'), token('acct-a', 'tenant-a')),
      entry(result('USER', 'u-1', 0.7), token('acct-a', 'tenant-b')),
    ]);

    expect(composed.removed).toBe(0);
  });

  it('preserves the order it was given, so the page order is the caller’s sort', () => {
    const composed = composeDistinctSubjects([
      entry(result('EXTERNAL', 'emp-2', 0.9, 'hr.employee-directory'), null),
      entry(result('EXTERNAL', 'emp-1', 0.7, 'hr.employee-directory'), null),
      entry(result('TICKET', 't-1', 0.5), null),
    ]);

    expect(composed.results.map((hit) => hit.sourceId)).toEqual(['emp-2', 'emp-1', 't-1']);
  });

  it('is PURE: it mutates neither its input nor the results it was given', () => {
    const entries = tied('RECORD', 'ACCOUNT');
    const snapshot = JSON.stringify(entries);

    const first = composeDistinctSubjects(entries);
    const second = composeDistinctSubjects(entries);

    expect(JSON.stringify(entries)).toBe(snapshot);
    expect(first.results.map((hit) => hit.sourceId)).toEqual(
      second.results.map((hit) => hit.sourceId)
    );
    expect(composeDistinctSubjects([])).toEqual({ results: [], removed: 0, ambiguousGroups: 0 });
  });
});

/**
 * THE PLATFORM'S OWN DECLARATIONS.
 *
 * The platform serves `USER` itself, so no descriptor declares its role: the declaration lives in the
 * platform's own vocabulary, and an undeclared source must answer `null` rather than acquire a default —
 * a default would silently decide a tie for a source nobody made a claim about.
 */
describe('platformIdentityRepresentation — the platform declares its own sources', () => {
  it('declares the USER source as an ACCOUNT, and every other platform source as no opinion', () => {
    expect(platformIdentityRepresentation('USER')).toBe('ACCOUNT');
    expect(platformIdentityRepresentation('TICKET')).toBeNull();
    expect(platformIdentityRepresentation('CONVERSATION')).toBeNull();
  });
});

/**
 * PHASE SEARCH-CORRESPONDENCE-2: PASSAGE AGGREGATION.
 *
 * A source may index ONE entity as several rows (a letter long enough to need several passages). The query
 * path presents one card per entity, and every number it reports — `count`, `sourceCounts`, `hasMore`,
 * paging — is derived AFTER this collapse, which is the only placement that keeps them consistent with the
 * page. What is pinned here is the decision itself: no aggregate id means pass-through, equal ids collapse to
 * the FIRST (highest-scoring, because the caller sorts first), and two SOURCES that happen to hold the same
 * opaque id never collapse each other's cards.
 */
describe('collapseAggregatedEntries — one indexed entity, one card', () => {
  const entry = (
    sourceKey: string,
    sourceId: string,
    score: number,
    aggregateEntityId?: string
  ): ComposableResult & { aggregateEntityId?: string } => ({
    result: result('EXTERNAL', sourceId, score, sourceKey),
    identity: null,
    representation: null,
    ...(aggregateEntityId === undefined ? {} : { aggregateEntityId }),
  });

  it('returns the list UNCHANGED when no entry states an aggregate id', () => {
    const entries = [
      entry('commerce.purchase-document', 'a', 0.9),
      entry('hr.leave-request', 'b', 0.8),
    ];

    const collapsed = collapseAggregatedEntries(entries);

    expect(collapsed.removed).toBe(0);
    expect(collapsed.results).toEqual(entries);
  });

  it('keeps the FIRST of a sorted group, which is the highest-scoring passage', () => {
    const entries = [
      entry('correspondence.letter', 'letter-1#2', 0.91, 'letter-1'),
      entry('correspondence.letter', 'letter-1#0', 0.88, 'letter-1'),
      entry('correspondence.letter', 'letter-2#1', 0.7, 'letter-2'),
    ];

    const collapsed = collapseAggregatedEntries(entries);

    expect(collapsed.removed).toBe(1);
    expect(collapsed.results.map((row) => row.result.sourceId)).toEqual([
      'letter-1#2',
      'letter-2#1',
    ]);
  });

  it('never collapses across sources: the same opaque id under two keys stays two cards', () => {
    const entries = [
      entry('correspondence.letter', 'shared#0', 0.9, 'shared'),
      entry('hr.leave-request', 'shared#0', 0.8, 'shared'),
    ];

    expect(collapseAggregatedEntries(entries).removed).toBe(0);
  });

  it('preserves order and never mutates the surviving entries', () => {
    const entries = [
      entry('correspondence.letter', 'a#0', 0.9, 'a'),
      entry('correspondence.letter', 'b#0', 0.8),
      entry('correspondence.letter', 'a#1', 0.7, 'a'),
    ];

    const collapsed = collapseAggregatedEntries(entries);

    expect(collapsed.results).toEqual([entries[0], entries[1]]);
    expect(collapsed.results[0]).toBe(entries[0]);
  });
});
