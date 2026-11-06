import type { SearchSourceType } from '../generated/core-client';
import { EXTERNAL_SEARCH_SOURCE_TYPE, type PlatformSearchSourceType } from './search.constants';

/**
 * WHICH IDENTIFIER FORMATS EXIST, AND WHICH PART OF THE INDEX EACH ONE OWNS.
 *
 * THE DEFECT THIS FILE EXISTS FOR
 * -------------------------------
 * `extractQueryIdentifiers` (`query-identifiers.ts`) answers "does this query NAME a code?". It cannot
 * answer "which rows is a query that names that code allowed to return?", and without that second
 * answer a recognised — but nonexistent — code is only a retrieval hint. Measured, before this file
 * (real PostgreSQL 16 + pgvector, deterministic provider double, `test/persian-record-quality.e2e-spec.ts`):
 *
 *   «E-9999 مرخصی استحقاقی»  →  FOUR rows, all of them OTHER employees' leave requests, every one of
 *                               them `matchedBy: { lexical: false, semantic: true }`
 *
 * No row carries `E-9999`. The identifier arm correctly returned nothing; the VECTOR arm then offered
 * its nearest neighbours (the query shares the corpus's leave-type vocabulary), each scored above
 * `MIN_SEMANTIC_RESULT_SIMILARITY`, and the panel presented four strangers as the answer to a question
 * about one specific person. That is not a ranking defect and it is not the floor's fault — a floor is
 * a property of the MODEL's score distribution, and no threshold can tell "a paraphrase of this" from
 * "a different employee".
 *
 * THE RULE THIS FILE STATES
 * -------------------------
 * A recognised identifier is a HARD CONSTRAINT ON THE NAMESPACE THAT CARRIES IT — no more and no less:
 *
 *   for every candidate whose (sourceType, sourceKey) belongs to a namespace an extracted format owns,
 *   the identifier arm is the ONLY way that candidate may be retrieved.
 *
 * Three properties follow, and all three are the point:
 *
 *  1. IT IS NOT GLOBAL. `hr-code` constrains the HR leave-request namespace and nothing else. A ticket
 *     whose text mentions an employee code is a LEGITIMATE answer for that code and stays reachable
 *     (`E-1042` must find the ticket that quotes `E-1042`), and every other source keeps its ordinary
 *     hybrid behaviour. "The query contains an identifier, therefore switch semantic search off" is
 *     exactly the crude rule this design avoids.
 *  2. IT IS SCOPED BY OWNERSHIP, NOT BY GUESSWORK. A format's namespaces come from the sources that
 *     DECLARE they carry it: the platform's own table below, plus every registered external source
 *     whose validated descriptor lists the format (`SearchSourceDescriptor.identifierFormats`). A
 *     source that never declared a format is never constrained by it.
 *  3. IT FAILS CLOSED WITHOUT INVENTING ANYTHING. An unregistered source key constrains nothing (there
 *     are no rows of it to consider), and a failed identifier arm leaves the constrained namespace
 *     EMPTY rather than filled with neighbours — a recognised code that cannot be resolved produces
 *     silence in its own domain, never a substitute entity.
 *
 * WHY THE TICKET NAMESPACE IS IN THE TABLE AND TICKET_COMMENT IS NOT. `TICKET` projects
 * `trackingNumber` (`search-indexer.service.ts`), so a tracking number is a claim about that row and
 * the row must be able to satisfy it. `TICKET_COMMENT` projects only `body`: the ticket-number contract
 * cannot be evaluated against a comment at all, so an identifier-constrained candidate set would
 * suppress comments that a plain lexical match had legitimately found — deleting real results for a
 * claim the source never made. "A source that cannot establish that a candidate belongs to the
 * identifier must not return it AS AN IDENTIFIER MATCH" — it is not labelled as one, and it is not
 * governed by this constraint.
 */

/**
 * The CLOSED set of identifier formats Global Search recognises.
 *
 * The extractor produces them and this constant is what the extractor, the hardening test and the
 * search-source descriptor validation all read, so "which formats exist" has ONE definition: a
 * descriptor cannot declare a format the extractor never emits, and a format cannot be added without
 * the validator seeing it.
 */
export const QUERY_IDENTIFIER_FORMATS = [
  'hr-code',
  'ticket-tracking-number',
  // PHASE SEARCH-CORRESPONDENCE-1: the official letter number of the Correspondence module —
  // `AR-{JalaliYear}-{5-digit sequence}` (`LetterNumberService.formatLetterNumber`, the ONE formatter
  // that mints it). It is a member of this closed set for the same reason the other two are: only the
  // owner can say the value is a code, and only the platform may recognise it.
  //
  // IT IS ALSO AN ANTI-COLLISION DECLARATION. `AR-1405-00042` SATISFIES `HR_CODE_PATTERN` (`^[A-Z0-9]
  // [A-Z0-9._/-]{0,63}$`) and used to be extracted as `hr-code` — which is a claim about HR's rows, so a
  // letter-number query silently constrained the HR namespaces. `formatOf` now tests the letter shape
  // FIRST, so a letter number is a letter number and never an employee code.
  'correspondence-letter-number',
] as const;

/** Which established contract recognised a candidate. */
export type QueryIdentifierFormat = (typeof QUERY_IDENTIFIER_FORMATS)[number];

/**
 * The PLATFORM's OWN sources, by the format each one carries.
 *
 * These sources have no descriptor to declare anything on — they are the platform's eight, projected
 * by `SearchIndexerService` — so their declaration lives beside the platform's other source facts.
 * An `EXTERNAL` row never appears here: a bounded context declares its own formats on its descriptor,
 * which is what keeps the platform from having to know `hr.leave-request` by name.
 */
export const PLATFORM_IDENTIFIER_NAMESPACES: Partial<
  Record<PlatformSearchSourceType, readonly QueryIdentifierFormat[]>
> = {
  TICKET: ['ticket-tracking-number'],
};

/**
 * One namespace of the index: a source type, plus the source key that distinguishes an EXTERNAL
 * source from its siblings (`''` for every platform source — `SearchDocument.sourceKey`).
 */
export interface SearchNamespace {
  readonly sourceType: SearchSourceType;
  readonly sourceKey: string;
}

/**
 * The namespaces the given formats own.
 *
 * `externalSourceKeys` is injected rather than looked up here: the registry is the only object that
 * knows which sources are registered in THIS process, and keeping this function pure is what lets the
 * rule be unit-tested without booting Nest (the same reason `search-ranking.ts` takes its weights as
 * arguments). A format that no source declared yields no namespace, so an unrecognised contributor
 * simply does not constrain anything.
 */
export function identifierNamespaces(
  formats: readonly QueryIdentifierFormat[],
  externalSourceKeys: (format: QueryIdentifierFormat) => readonly string[]
): SearchNamespace[] {
  const namespaces: SearchNamespace[] = [];
  const seen = new Set<string>();

  const add = (sourceType: string, sourceKey: string) => {
    const key = `${sourceType}:${sourceKey}`;
    if (seen.has(key)) return;
    seen.add(key);
    namespaces.push({ sourceType: sourceType as SearchSourceType, sourceKey });
  };

  for (const format of new Set(formats)) {
    for (const [sourceType, declared] of Object.entries(PLATFORM_IDENTIFIER_NAMESPACES)) {
      if (declared?.includes(format)) add(sourceType, '');
    }

    for (const sourceKey of externalSourceKeys(format)) {
      add(EXTERNAL_SEARCH_SOURCE_TYPE, sourceKey);
    }
  }

  return namespaces;
}

/**
 * Whether a candidate sits in a namespace an extracted identifier owns.
 *
 * The comparison is EXACT on both fields. `sourceKey` is `''` for a platform source in the index and
 * absent on a candidate that came from a platform row, so the absent case is folded to the empty
 * string rather than treated as a wildcard — a wildcard here would make one identifier suppress
 * every source.
 */
export function isIdentifierConstrained(
  candidate: { readonly sourceType: SearchSourceType; readonly sourceKey?: string },
  namespaces: readonly SearchNamespace[]
): boolean {
  const sourceKey = candidate.sourceKey ?? '';

  return namespaces.some(
    (namespace) =>
      namespace.sourceType === candidate.sourceType && namespace.sourceKey === sourceKey
  );
}
