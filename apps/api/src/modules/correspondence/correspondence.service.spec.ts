import {
  buildLetterDateRange,
  buildRecipientPlan,
  displayUserName,
  letterDateToInstant,
  MAX_SEARCH_QUERY_TOKENS,
  normalizePersianQuery,
  parseDateBound,
  projectLetter,
  rankLettersByRelevance,
  recipientBccWhere,
  scoreLetterRelevance,
  tokenizeSearchQuery,
  unknownUserProfile,
} from './correspondence.service';
import type { LetterBaseRow, RelevanceScorable } from './correspondence.service';
import { BadRequestException } from '@nestjs/common';

/**
 * Phase 50: pure domain decisions of CorrespondenceService. The TRANSACTIONAL and
 * authorization behaviour is covered by real-Postgres integration specs; this file
 * pins the rules a caller depends on before any I/O happens.
 */
describe('buildRecipientPlan', () => {
  it('collapses a user present in TO and CC to TO (stronger edge wins)', () => {
    const plan = buildRecipientPlan(['a', 'b'], ['a', 'c'], []);
    const row = plan.rows.find((r) => r.userId === 'a');
    expect(row?.kind).toBe('TO');
    expect(plan.rows.filter((r) => r.userId === 'a')).toHaveLength(1);
  });

  it('collapses a user present in CC and BCC to CC', () => {
    const plan = buildRecipientPlan([], ['a'], ['a']);
    expect(plan.rows).toEqual([{ userId: 'a', kind: 'CC' }]);
  });

  it('keeps BCC only for users in no stronger list', () => {
    const plan = buildRecipientPlan(['to'], ['cc'], ['bcc', 'to']);
    expect(plan.rows).toEqual([
      { userId: 'to', kind: 'TO' },
      { userId: 'cc', kind: 'CC' },
      { userId: 'bcc', kind: 'BCC' },
    ]);
  });

  it('deduplicates within a single array, first occurrence wins', () => {
    const plan = buildRecipientPlan(['a', 'a', 'b'], undefined, undefined);
    expect(plan.rows).toEqual([
      { userId: 'a', kind: 'TO' },
      { userId: 'b', kind: 'TO' },
    ]);
  });

  it('produces an empty plan for no recipients (drafts may be unaddressed)', () => {
    expect(buildRecipientPlan(undefined, undefined, undefined).rows).toEqual([]);
  });
});

describe('letterDateToInstant', () => {
  it('converts a Jalali date key to the canonical midnight-in-Tehran instant', () => {
    const instant = letterDateToInstant('1405/01/01');
    // Farvardin 1, 1405 = 2026-03-21; midnight Tehran = 2026-03-20T20:30:00Z.
    expect(instant?.toISOString()).toBe('2026-03-20T20:30:00.000Z');
  });

  it('returns null for an absent date (defaults to send instant later)', () => {
    expect(letterDateToInstant(null)).toBeNull();
    expect(letterDateToInstant(undefined)).toBeNull();
    expect(letterDateToInstant('')).toBeNull();
  });

  it('rejects a malformed key instead of silently mis-dating the letter', () => {
    expect(() => letterDateToInstant('1405/13/01')).toThrow(BadRequestException);
    expect(() => letterDateToInstant('2026/03/21')).toThrow(BadRequestException);
    expect(() => letterDateToInstant('not-a-date')).toThrow(BadRequestException);
  });
});

describe('normalizePersianQuery', () => {
  it('folds Arabic Yeh/Kaf onto Persian forms', () => {
    expect(normalizePersianQuery('يارت كرد')).toBe('یارت کرد');
  });

  it('collapses ZWNJ and repeated whitespace', () => {
    expect(normalizePersianQuery('نامه\u200Cاداری   دوم')).toBe('نامه اداری دوم');
  });
});

describe('parseDateBound', () => {
  it('accepts ISO bounds', () => {
    expect(parseDateBound('2026-01-01T00:00:00.000Z').toISOString()).toBe(
      '2026-01-01T00:00:00.000Z',
    );
  });

  it('rejects garbage bounds instead of widening the result set', () => {
    expect(() => parseDateBound('yesterday')).toThrow(BadRequestException);
  });
});

describe('displayUserName', () => {
  it('joins names and never leaks an email-like fallback', () => {
    expect(displayUserName({ id: 'x', firstName: 'علی', lastName: 'محمدی', avatarUrl: null, jobTitle: null, department: null })).toBe('علی محمدی');
    expect(displayUserName(null)).toBe('نامشخص');
    expect(
      displayUserName({ id: 'x', firstName: null, lastName: null, avatarUrl: null, jobTitle: null, department: null }),
    ).toBe('کاربر');
  });
});

/**
 * Phase 50-MOD-CORR: the projection is PURE and takes identity as a parameter.
 *
 * Before the extraction it read `letter.sender` through a Core relation. Now the
 * caller hydrates identity through the platform directory port and passes it in, and
 * these two cases pin the consequence that matters: a letter whose author no longer
 * exists is still a letter, and it still names the historical actor.
 */
describe('projectLetter + unknownUserProfile (identity is injected, not related)', () => {
  const row = {
    id: 'l1',
    letterNumber: 'AR-1405-00001',
    subject: 'موضوع نامه',
    category: null,
    urgency: 'NORMAL' as const,
    classification: 'NORMAL' as const,
    status: 'SENT' as const,
    letterDate: null,
    sentAt: null,
    readyAt: null,
    createdAt: new Date('2026-09-15T00:00:00.000Z'),
    updatedAt: new Date('2026-09-15T00:00:00.000Z'),
    senderId: 'u1',
    signatureId: null,
  } as unknown as LetterBaseRow;

  it('projects the allowlisted shape and never the internal isolation metadata', () => {
    const dto = projectLetter(row, unknownUserProfile('u1'));

    expect(dto.sender.id).toBe('u1');
    expect(dto.letterNumber).toBe('AR-1405-00001');
    expect(dto).not.toHaveProperty('senderId');
    expect(dto).not.toHaveProperty('tenantId');
    expect(dto).not.toHaveProperty('signatureId');
  });

  it('renders an actor the directory no longer knows instead of dropping the letter (D2)', () => {
    // Reachable BY DESIGN: cutting the CASCADE from identity to business documents
    // means a letter survives its author's deletion, so this is a normal state.
    const dto = projectLetter(row, unknownUserProfile('deleted-user'));

    expect(dto.sender.id).toBe('deleted-user');
    expect(displayUserName(dto.sender)).toBe('کاربر');
  });

  it('fabricates no identity for an unknown actor', () => {
    expect(unknownUserProfile('u9')).toEqual({
      id: 'u9',
      firstName: null,
      lastName: null,
      avatarUrl: null,
      jobTitle: null,
      department: null,
    });
  });
});

/**
 * PHASE SEARCH-CORRESPONDENCE-13 (§2.1): the free-text query becomes EVERY word, ANDed.
 * The Phase 12 build kept only `needles[0]`, so "نامه اداری" searched as "نامه".
 */
describe('tokenizeSearchQuery (PHASE 13 §2.1)', () => {
  it('splits a multi-word query into every word, in order', () => {
    expect(tokenizeSearchQuery('\u0646\u0627\u0645\u0647  \u0627\u062F\u0627\u0631\u06CC')).toEqual([
      '\u0646\u0627\u0645\u0647',
      '\u0627\u062F\u0627\u0631\u06CC',
    ]);
  });

  it('folds Arabic Yeh/Kaf and collapses ZWNJ exactly as the index does', () => {
    // Input uses Arabic Yeh (U+064A), Arabic Kaf (U+0643) and a ZWNJ (U+200C).
    expect(
      tokenizeSearchQuery('\u064A\u0627\u0631\u062A\u200C\u0643\u0631\u062F'),
    ).toEqual(['\u06CC\u0627\u0631\u062A', '\u06A9\u0631\u062F']);
  });

  it('bounds the token count so the generated predicate stays arithmetic', () => {
    const many = Array.from({ length: MAX_SEARCH_QUERY_TOKENS + 3 }, (_, i) => `w${i}`).join(' ');
    expect(tokenizeSearchQuery(many)).toHaveLength(MAX_SEARCH_QUERY_TOKENS);
  });

  it('returns nothing for an absent or blank query', () => {
    expect(tokenizeSearchQuery(undefined)).toEqual([]);
    expect(tokenizeSearchQuery('   ')).toEqual([]);
  });
});

/**
 * PHASE SEARCH-CORRESPONDENCE-13 (§2.3): the date range bounds the letter's OFFICIAL date,
 * on whole Asia/Tehran days. The Phase 12 build compared ISO instants against `createdAt`.
 */
describe('buildLetterDateRange (PHASE 13 §2.3)', () => {
  it('maps dateFrom to the START of the named Tehran day', () => {
    const range = buildLetterDateRange('1405/01/01', undefined);
    // Farvardin 1, 1405 = 2026-03-21; its midnight in Tehran is 2026-03-20T20:30:00Z.
    expect((range.gte as Date).toISOString()).toBe('2026-03-20T20:30:00.000Z');
    expect(range.lt).toBeUndefined();
  });

  it('maps dateTo to the start of the NEXT day, so the whole named day is INCLUDED', () => {
    const range = buildLetterDateRange(undefined, '1405/01/01');
    expect((range.lt as Date).toISOString()).toBe('2026-03-21T20:30:00.000Z');
    expect(range.gte).toBeUndefined();
  });

  it('is an open range when neither bound is given', () => {
    expect(buildLetterDateRange(undefined, undefined)).toEqual({});
  });

  it('rejects a malformed key instead of silently widening the range', () => {
    expect(() => buildLetterDateRange('2026-03-21', undefined)).toThrow(BadRequestException);
    expect(() => buildLetterDateRange(undefined, '1405/13/01')).toThrow(BadRequestException);
  });
});

/**
 * PHASE SEARCH-CORRESPONDENCE-13 (§3): the REAL `order=relevant`, where the Phase 12 build
 * silently returned newest-first. The ranking is pure, so it is pinned without a database.
 */
describe('rankLettersByRelevance (PHASE 13 §3)', () => {
  const row = (id: string, over: Partial<RelevanceScorable> = {}): RelevanceScorable => ({
    id,
    letterNumber: null,
    subject: '',
    category: null,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    ...over,
  });

  it('ranks an exact official number above the same text appearing in a subject', () => {
    const byNumber = row('num', { letterNumber: 'AR-1405-00042' });
    const bySubject = row('sub', { subject: 'about AR-1405-00042 today' });

    expect(scoreLetterRelevance(byNumber, ['ar-1405-00042'], 'ar-1405-00042')).toBeGreaterThan(
      scoreLetterRelevance(bySubject, ['ar-1405-00042'], 'ar-1405-00042'),
    );
    expect(
      rankLettersByRelevance([bySubject, byNumber], ['ar-1405-00042'], 'ar-1405-00042').map(
        (entry) => entry.id,
      ),
    ).toEqual(['num', 'sub']);
  });

  it('ranks the query as a PHRASE above its words appearing apart', () => {
    const phrase = row('phrase', { subject: 'annual leave policy' });
    const apart = row('apart', { subject: 'leave of the annual report' });

    expect(
      rankLettersByRelevance([apart, phrase], ['annual', 'leave'], 'annual leave').map(
        (entry) => entry.id,
      ),
    ).toEqual(['phrase', 'apart']);
  });

  it('breaks an equal score by recency, then by id, so the order is total', () => {
    const older = row('old', { subject: 'alpha', createdAt: new Date('2026-01-01T00:00:00.000Z') });
    const newer = row('new', { subject: 'alpha', createdAt: new Date('2026-02-01T00:00:00.000Z') });
    expect(rankLettersByRelevance([older, newer], ['alpha'], 'alpha').map((e) => e.id)).toEqual([
      'new',
      'old',
    ]);

    // Same score AND same recency: id ascending, so two runs cannot disagree.
    const x = row('x', { subject: 'alpha' });
    const y = row('y', { subject: 'alpha' });
    expect(rankLettersByRelevance([y, x], ['alpha'], 'alpha').map((e) => e.id)).toEqual(['x', 'y']);
  });

  it('keeps newest-first when nothing matches (a zero score reorders nothing)', () => {
    const first = row('first', { createdAt: new Date('2026-01-01T00:00:00.000Z') });
    const second = row('second', { createdAt: new Date('2026-02-01T00:00:00.000Z') });
    expect(rankLettersByRelevance([first, second], ['zzz'], 'zzz').map((e) => e.id)).toEqual([
      'second',
      'first',
    ]);
  });

  it('matches across the Arabic/Persian letter folds on both sides', () => {
    // The field carries Arabic Kaf (U+0643); the query token carries Persian Kaf (U+06A9).
    const rows = [row('plain', { subject: 'zzz' }), row('arabic', { subject: '\u0643\u0627\u0631\u062A' })];
    expect(
      rankLettersByRelevance(rows, ['\u06A9\u0627\u0631\u062A'], '\u06A9\u0627\u0631\u062A')[0].id,
    ).toBe('arabic');
  });

  it('is deterministic: the same input yields the same order', () => {
    const rows = [row('a', { subject: 'alpha' }), row('b', { subject: 'alpha' }), row('c', { subject: 'alpha' })];
    const once = rankLettersByRelevance(rows, ['alpha'], 'alpha').map((e) => e.id);
    const twice = rankLettersByRelevance([...rows].reverse(), ['alpha'], 'alpha').map((e) => e.id);
    expect(twice).toEqual(once);
  });
});

/**
 * PHASE SEARCH-CORRESPONDENCE-13 (§5): the BCC confidentiality rule, as the one relation
 * filter the result page is read through. The Phase 12 search read EVERY recipient edge and
 * projected every one — a BCC identity reached every viewer of the result card.
 */
describe('recipientBccWhere (PHASE 13 §5)', () => {
  const scope = {
    userId: 'me',
    tenantId: 't1',
    canManage: false,
    canReadConfidential: false,
    canWriteConfidential: false,
  };

  it('never opens BCC rows to an ordinary caller, and keeps their OWN bcc row', () => {
    const where = recipientBccWhere(scope) as { OR: unknown[] };

    expect(where.OR).toContainEqual({ kind: { not: 'BCC' } });
    expect(where.OR).toContainEqual({ userId: 'me' });
    expect(where.OR).toContainEqual({ letter: { senderId: 'me' } });
    // Prove the filter is PRESENT: an unfiltered `{}` would expose every BCC identity.
    expect(where).not.toEqual({});
  });

  it('gives the sender every BCC identity (they addressed the letter)', () => {
    const where = recipientBccWhere({ ...scope, userId: 'author' }) as { OR: unknown[] };
    expect(where.OR).toContainEqual({ letter: { senderId: 'author' } });
  });

  it('lets a manager read BCC on ORDINARY letters only, without confidential.read', () => {
    const where = recipientBccWhere({ ...scope, canManage: true }) as { OR: unknown[] };
    expect(where.OR).toContainEqual({ letter: { classification: 'NORMAL' } });
    // Still filtered: a confidential letter's BCC rows remain hidden.
    expect(where).not.toEqual({});
  });

  it('opens every BCC row only to a manager who ALSO holds confidential.read', () => {
    expect(recipientBccWhere({ ...scope, canManage: true, canReadConfidential: true })).toEqual({});
  });
});