import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  PLATFORM_IDENTIFIER_NAMESPACES,
  QUERY_IDENTIFIER_FORMATS,
  identifierNamespaces,
  isIdentifierConstrained,
} from './identifier-domains';
import { extractQueryIdentifiers } from './query-identifiers';

/**
 * WHICH PART OF THE INDEX A RECOGNISED IDENTIFIER SPEAKS FOR.
 *
 * The rule is small and the consequences are not, so it is pinned twice: here for the pure mapping,
 * and in `test/persian-record-quality.e2e-spec.ts` for what a user sees over HTTP against a real
 * cluster. The case that matters is the one that is NOT asserted here because it is not a property of
 * this function — «E-9999 مرخصی استحقاقی» returning four other employees' leave requests — which needs
 * a real vector index to reproduce and is measured there.
 */
describe('identifier domains', () => {
  const HR_SOURCE_KEY = 'hr.leave-request';

  /** The registry, as the query path will supply it: only the keys that declared the format. */
  const declaring = (declarations: Record<string, readonly string[]>) => (format: string) =>
    declarations[format] ?? [];

  describe('the closed format vocabulary', () => {
    it('is exactly the three contracts this repository owns', () => {
      expect(QUERY_IDENTIFIER_FORMATS).toEqual([
        'hr-code',
        'ticket-tracking-number',
        // PHASE SEARCH-CORRESPONDENCE-1: the official letter number, owned by
        // `LetterNumberService`/`formatLetterNumber`. It joins the closed set because only the owner may
        // say a value is a code, and only the platform may recognise it.
        'correspondence-letter-number',
      ]);
    });

    it('has no dead member: every format is one the extractor can actually produce', () => {
      // A format nothing emits would be a domain that can never be constrained — a silent hole. Each
      // example is the smallest query that yields its format.
      const produced = new Set([
        ...extractQueryIdentifiers('E-1042').map((identifier) => identifier.format),
        ...extractQueryIdentifiers('TK-ABCDEFGHJK').map((identifier) => identifier.format),
        ...extractQueryIdentifiers('AR-1405-00042').map((identifier) => identifier.format),
      ]);

      expect([...produced].sort()).toEqual([...QUERY_IDENTIFIER_FORMATS].sort());
    });
  });

  describe('the platform table', () => {
    it('assigns the tracking number to TICKET, the source that projects it', () => {
      expect(PLATFORM_IDENTIFIER_NAMESPACES.TICKET).toEqual(['ticket-tracking-number']);
    });

    it('does NOT assign it to TICKET_COMMENT, which projects only `body`', () => {
      // A comment carries no tracking number, so the contract cannot be evaluated against it. Placing
      // it in the domain would suppress comments that the plain lexical arm had legitimately found —
      // real results deleted for a claim the source never made. Asserting the ABSENCE keeps the
      // argument from being quietly reversed.
      expect(PLATFORM_IDENTIFIER_NAMESPACES.TICKET_COMMENT).toBeUndefined();
    });

    it('names no format outside the closed set', () => {
      for (const formats of Object.values(PLATFORM_IDENTIFIER_NAMESPACES)) {
        for (const format of formats ?? []) {
          expect(QUERY_IDENTIFIER_FORMATS).toContain(format);
        }
      }
    });
  });

  describe('identifierNamespaces', () => {
    it('resolves the platform half and the declared external half', () => {
      expect(
        identifierNamespaces(
          ['ticket-tracking-number', 'hr-code'],
          declaring({ 'hr-code': [HR_SOURCE_KEY] })
        )
      ).toEqual([
        { sourceType: 'TICKET', sourceKey: '' },
        { sourceType: 'EXTERNAL', sourceKey: HR_SOURCE_KEY },
      ]);
    });

    it('constrains NOTHING when no registered source declared the format', () => {
      // The honest state of a process where the owning module is not composed: there are no rows of
      // that source to be wrong about, and no other source may be suppressed on its behalf.
      expect(identifierNamespaces(['hr-code'], declaring({}))).toEqual([]);
    });

    it('de-duplicates both formats and namespaces, so duplicates cannot multiply work', () => {
      expect(
        identifierNamespaces(
          ['hr-code', 'hr-code'],
          declaring({ 'hr-code': [HR_SOURCE_KEY, HR_SOURCE_KEY] })
        )
      ).toEqual([{ sourceType: 'EXTERNAL', sourceKey: HR_SOURCE_KEY }]);
    });

    it('keeps two declaring sources with the same format apart', () => {
      expect(
        identifierNamespaces(
          ['hr-code'],
          declaring({ 'hr-code': ['hr.leave-request', 'hr.mission'] })
        )
      ).toEqual([
        { sourceType: 'EXTERNAL', sourceKey: 'hr.leave-request' },
        { sourceType: 'EXTERNAL', sourceKey: 'hr.mission' },
      ]);
    });

    it('is empty for an empty query', () => {
      expect(identifierNamespaces([], declaring({ 'hr-code': [HR_SOURCE_KEY] }))).toEqual([]);
    });
  });

  describe('isIdentifierConstrained', () => {
    const namespaces = [
      { sourceType: 'TICKET' as const, sourceKey: '' },
      { sourceType: 'EXTERNAL' as const, sourceKey: HR_SOURCE_KEY },
    ];

    it('matches a platform candidate by its EMPTY source key, absent or spelled out', () => {
      // In the index a platform row's `sourceKey` is `''` (it is part of the unique key); a candidate
      // may arrive with the field absent. Both mean the same row, and neither may act as a wildcard.
      expect(isIdentifierConstrained({ sourceType: 'TICKET', sourceKey: '' }, namespaces)).toBe(
        true
      );
      expect(isIdentifierConstrained({ sourceType: 'TICKET' }, namespaces)).toBe(true);
    });

    it('matches an EXTERNAL candidate by its exact source key', () => {
      expect(
        isIdentifierConstrained({ sourceType: 'EXTERNAL', sourceKey: HR_SOURCE_KEY }, namespaces)
      ).toBe(true);
    });

    it('does NOT match another external source of the same type', () => {
      // The whole point of carrying the key: one external source declaring a format must not
      // constrain its siblings.
      expect(
        isIdentifierConstrained(
          { sourceType: 'EXTERNAL', sourceKey: 'commerce.purchase-document' },
          namespaces
        )
      ).toBe(false);
    });

    it('does NOT match an unconstrained platform source', () => {
      expect(isIdentifierConstrained({ sourceType: 'MESSAGE', sourceKey: '' }, namespaces)).toBe(
        false
      );
      expect(
        isIdentifierConstrained({ sourceType: 'TICKET_COMMENT', sourceKey: '' }, namespaces)
      ).toBe(false);
    });

    it('constrains nothing when there are no namespaces', () => {
      expect(isIdentifierConstrained({ sourceType: 'TICKET', sourceKey: '' }, [])).toBe(false);
    });
  });

  /**
   * THE DRIFT GUARD THAT MATTERS MOST.
   *
   * The rule above is worthless if the source that owns the employee code stops DECLARING it: the
   * namespace would silently vanish and «E-9999 مرخصی استحقاقی» would return four strangers again,
   * with every other test in this repository still green. So the declaration is read from HR's own
   * adapter source and asserted here.
   */
  describe('the HR leave source still declares its identifier format', () => {
    const leaveSource = readFileSync(
      join(__dirname, '..', 'modules', 'hr', 'leave', 'leave-search-source.service.ts'),
      'utf8'
    );

    it("declares `identifierFormats: ['hr-code']` beside the key it owns", () => {
      expect(leaveSource).toContain("identifierFormats: ['hr-code']");
      expect(leaveSource).toContain('key: HR_LEAVE_SEARCH_SOURCE_KEY');
    });

    it('declares only formats the extractor produces', () => {
      const declared = /identifierFormats:\s*\[([^\]]*)\]/.exec(leaveSource)?.[1] ?? '';
      const formats = [...declared.matchAll(/'([a-z-]+)'/g)].map((match) => match[1]);

      expect(formats.length).toBeGreaterThan(0);

      for (const format of formats) {
        expect(QUERY_IDENTIFIER_FORMATS).toContain(format);
      }
    });
  });
});
