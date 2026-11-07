import { coreGet } from './core-http';

/**
 * Phase 49J: Global Search client.
 *
 * Mirrors `GET /search` exactly, and mirrors it NARROWLY: `q`, `limit`, `offset` and an
 * optional `sourceType`. The API runs `forbidNonWhitelisted`, so any other parameter is
 * REJECTED rather than ignored — which is why there is no `tenantId`, `userId` or
 * `includeInternal` argument anywhere in this file. Identity and tenant come from the
 * authenticated session server-side; the client is structurally unable to ask for
 * someone else's results.
 *
 * SNIPPETS ARE PLAIN TEXT WITH OFFSETS, never HTML. The server returns `snippet` plus
 * `highlights` (character ranges into that snippet) and the UI builds text nodes from
 * them, so a matched message body can never carry markup into the DOM. Any component
 * that renders a snippet must use the offsets — never `dangerouslySetInnerHTML`.
 */

/**
 * The eight indexed PLATFORM sources plus `EXTERNAL` — the marker a bounded context's
 * result carries (the server adds it exactly once, in `search.types.ts`). Kept in one
 * union because the wire sends both in the same `sourceType` field.
 */
export type SearchSourceType =
  | 'TICKET'
  | 'TICKET_COMMENT'
  | 'SURVEY'
  | 'MESSAGE'
  | 'CONVERSATION'
  | 'NOTIFICATION'
  | 'REMINDER'
  | 'USER'
  | 'EXTERNAL';

/**
 * The platform-owned members — exactly the eight the facet chips and the label record
 * cover. `EXTERNAL` is deliberately NOT a facet: `SearchQueryDto`'s allowlist does not
 * accept it as a filter (a product decision recorded in P-SEARCH-SOURCE §AA.4), so a
 * chip for it would be a control that 422s. External results still appear under "همه"
 * and are labelled individually by `searchSourceLabel`.
 */
export type PlatformSearchSourceType = Exclude<SearchSourceType, 'EXTERNAL'>;

/** Retrieval mode the server reports. `LEXICAL` means the semantic arm did not run. */
export type SearchMode = 'HYBRID' | 'LEXICAL';

/** A highlight range, as offsets into `SearchResult.snippet`. Half-open: [start, end). */
export interface SearchHighlight {
  start: number;
  end: number;
}

export interface SearchNavigation {
  /** In-app route. Built server-side from route constants, never from matched text. */
  href: string;
  /** Optional element id to scroll to inside the target page. */
  anchor?: string;
}

export interface SearchResult {
  sourceType: SearchSourceType;
  /**
   * Present ONLY when `sourceType` is `EXTERNAL`: the STABLE registered key of the
   * bounded context that contributed the row (e.g. `commerce.purchase-document`), so a
   * client can label it. Absent (omitted, not `undefined`) for platform results — the
   * server keeps their wire shape byte-identical.
   */
  sourceKey?: string;
  sourceId: string;
  title: string;
  /** Plain text. Render with `highlights`; never as HTML. */
  snippet: string;
  highlights: SearchHighlight[];
  score: number;
  matchedBy: { lexical: boolean; semantic: boolean };
  /** ISO string over the wire, even though the server types it as a Date. */
  timestamp: string;
  navigation: SearchNavigation;
}

/**
 * PHASE P-INTENT: one intent suggestion.
 *
 * A NAVIGATION AFFORDANCE, NOT A RESULT, and the type is separate from `SearchResult` to keep that
 * distinction structural: there is no `sourceId` to open, no `snippet` to highlight and no score
 * that is comparable with a retrieval score. `route` is a page the server has already checked
 * exists and that the caller is allowed to open — the client never builds it.
 *
 * THE LABEL, DESCRIPTION AND REASON COME FROM THE SERVER, unlike every other label in this file.
 * The catalogue is the platform's own vocabulary of its own capabilities (not presentation of
 * somebody else's data), it must be filterable before it is serialized, and it lives next to the
 * permission that guards each route. `score` is present for ordering only — it is NOT a
 * probability, which is why the UI renders `confidence` and never the number.
 */
export interface SearchIntentSuggestion {
  /** Stable catalogue id, e.g. `hr.leave.create`. For analytics and `data-*`; never branched on. */
  id: string;
  label: string;
  description: string;
  /** In-app route that performs the capability. Server-built, never user input. */
  route: string;
  /** The gating module, when the capability is module-scoped. Omitted for personal surfaces. */
  moduleId?: string;
  /** Persian explanation: the matched terms, or the catalogue's curated sentence. */
  reason: string;
  matchedTerms: string[];
  score: number;
  confidence: 'HIGH' | 'MEDIUM';
  matchedBy: { lexical: boolean; semantic: boolean };
}

/**
 * The two confidence words the UI may show.
 *
 * TWO, NEVER A PERCENTAGE: a score here is an ordering device built from an overlap ratio and a
 * cosine similarity, neither of which is a calibrated probability. Presenting "87%" would be a
 * precision the system does not have.
 */
export const INTENT_CONFIDENCE_LABELS: Record<SearchIntentSuggestion['confidence'], string> = {
  HIGH: 'مطابقت بالا',
  MEDIUM: 'مطابقت متوسط',
};

export interface SearchResponse {
  query: string;
  /** The normalized form actually searched. Explains otherwise-surprising hits. */
  normalizedQuery: string;
  results: SearchResult[];
  count: number;
  hasMore: boolean;
  mode: SearchMode;
  /**
   * True when semantic retrieval was unavailable and recall is reduced.
   *
   * NO REASON IS PROVIDED, by design: provider identity and credential state are
   * administrative facts. The UI says results may be incomplete and says nothing about
   * why.
   */
  degraded: boolean;
  sourceCounts: Partial<Record<SearchSourceType, number>>;
  /**
   * PHASE SEARCH-14 (P-INTENT): NAVIGATION AFFORDANCES — A SEPARATE CAPABILITY from retrieval,
   * presented in the same panel.
   *
   * Each names a route that already exists and that the SERVER verified this caller may open
   * (`IntentAvailabilityService` asks RBAC and the entitlement registry per candidate and drops
   * what it may not offer), so the client renders them without applying a gate of its own. They are
   * computed from the platform's capability catalogue rather than from indexed rows, which is why a
   * query can suggest a capability while matching no result — and why the field is filled even when
   * `results` is empty.
   *
   * ALWAYS AN ARRAY, `[]` when empty: an absent field would make the client distinguish "this server
   * is too old to suggest" from "nothing to suggest", and only the second is a fact.
   */
  intents: IntentSuggestion[];
}

/**
 * One intent suggestion, mirroring `IntentSuggestionDto` on the server.
 *
 * NOTHING HERE EXECUTES ANYTHING: there is no `action`, no callback and no id to POST. A suggestion
 * is a link to a page, and it can only ever be that.
 */
export interface IntentSuggestion {
  id: string;
  label: string;
  description: string;
  /** A page route built server-side. Never assembled from matched text. */
  route: string;
  /** Present ONLY when the destination is module-scoped. Omitted for a personal surface. */
  moduleId?: string;
  /** Persian, explains WHY it is here: the matched terms, or the capability's curated line. */
  reason: string;
  /** The curated terms the query hit, most specific first. Empty for a signal-based match. */
  matchedTerms: string[];
  score: number;
  /**
   * A TWO-VALUE BUCKET, never a percentage. The server's `score` orders suggestions; it is not a
   * probability of anything (`HIGH` = something specific matched, `MEDIUM` = prefix-only signal).
   */
  confidence: 'HIGH' | 'MEDIUM';
  matchedBy: { lexical: boolean; semantic: boolean };
}

/** Backend defaults and caps, mirrored so the UI never asks for more than it can get. */
export const SEARCH_PAGE_SIZE = 20;
export const SEARCH_MAX_PAGE_SIZE = 50;
export const MIN_SEARCH_QUERY = 2;
export const MAX_SEARCH_QUERY = 120;

/**
 * Persian labels for the facet chips. Exhaustive over `PlatformSearchSourceType` —
 * the eight platform sources — and deliberately NOT over `EXTERNAL`, because an
 * external row's label belongs to its source KEY (below), not to one shared badge.
 */
export const SEARCH_SOURCE_LABELS: Record<PlatformSearchSourceType, string> = {
  TICKET: 'تیکت‌ها',
  TICKET_COMMENT: 'پاسخ‌های تیکت',
  SURVEY: 'نظر‌سنجی‌ها',
  MESSAGE: 'پیام‌ها',
  CONVERSATION: 'گفتگو‌ها',
  NOTIFICATION: 'اطلاع‌رسانی‌ها',
  REMINDER: 'یادآور‌ها',
  USER: 'همکاران',
};

/**
 * Labels for EXTERNAL results, keyed by the registered SOURCE KEY — the same place
 * the eight platform labels live, client-side, with the identifier the server echoes.
 * SIX entries today: Commerce's purchase document (C9, GAP-5), HR's FOUR sources — the leave
 * request (HR-SEARCH-1), the mission request (HR-SEARCH-2), the attendance record (HR-SEARCH-3)
 * and the employee directory (HR-SEARCH-4) — and Correspondence's letter
 * (SEARCH-CORRESPONDENCE-1), each in its own surface's confirmed vocabulary.
 */
export const SEARCH_EXTERNAL_SOURCE_LABELS: Record<string, string> = {
  'commerce.purchase-document': 'سند درخواست خرید',
  'hr.leave-request': 'درخواست مرخصی',
  'hr.mission-request': 'درخواست مأموریت',
  // PHASE HR-SEARCH-3: HR's attendance register, in the register's OWN noun — «رکورد تردد» on the
  // surface whose title is «حضور و غیاب».
  'hr.attendance-record': 'رکورد حضور و غیاب',
  // PHASE HR-SEARCH-4: HR's EMPLOYEE DIRECTORY. The label names the SURFACE («دایرکتوری کارکنان»), not
  // a person, because the result is a personnel record and its title already says whose it is.
  'hr.employee-directory': 'دایرکتوری کارکنان',
  // PHASE SEARCH-CORRESPONDENCE-1: the Correspondence module's FIRST source — the official letter. The
  // label is the module's own noun for the row, in the plural the platform's other badges use
  // («تیکت‌ها», «پیام‌ها»), rather than a page title: this source covers letters on every
  // correspondence page, so no single surface name describes the result. The card's own title carries
  // the letter number and the subject, which is what identifies ONE letter.
  'correspondence.letter': 'نامه‌ها',
};

/** Badge for an external source this client does not know yet — existing vocabulary. */
export const SEARCH_UNKNOWN_SOURCE_LABEL = 'سایر';

/**
 * The badge text for one result: a platform source's own label, or the external
 * source's key label — never an invented term, never a raw key when a known label
 * exists.
 */
export function searchSourceLabel(
  result: Pick<SearchResult, 'sourceType' | 'sourceKey'>
): string {
  if (result.sourceType !== 'EXTERNAL') {
    return SEARCH_SOURCE_LABELS[result.sourceType];
  }

  return SEARCH_EXTERNAL_SOURCE_LABELS[result.sourceKey ?? ''] ?? SEARCH_UNKNOWN_SOURCE_LABEL;
}

export interface SearchOptions {
  limit?: number;
  offset?: number;
  sourceType?: SearchSourceType;
}

/**
 * Runs one search.
 *
 * `q` is encoded by `URLSearchParams` — the query is arbitrary user text including
 * Persian characters, `&`, `#` and `+`, every one of which would corrupt the query
 * string unencoded. `limit` is clamped client-side too, so an oversized request is never
 * even sent (the server caps it as well; this just avoids a pointless round trip that
 * silently returns fewer rows than asked for).
 */
export async function globalSearch(q: string, options: SearchOptions = {}): Promise<SearchResponse> {
  const params = new URLSearchParams({ q });

  const limit = Math.min(options.limit ?? SEARCH_PAGE_SIZE, SEARCH_MAX_PAGE_SIZE);
  params.set('limit', String(limit));

  if (options.offset && options.offset > 0) {
    params.set('offset', String(options.offset));
  }

  if (options.sourceType) {
    params.set('sourceType', options.sourceType);
  }

  return coreGet<SearchResponse>(`/search?${params.toString()}`);
}

/**
 * Persian absolute date/time for a result.
 *
 * Absolute rather than relative, and duplicated from `notifications-api` rather than
 * imported from it: search results are not notifications, and reaching into another
 * feature's module for a formatter would couple the two. No date library is added —
 * `Intl` is already the project's formatter of record for wire timestamps.
 *
 * An unparseable value yields an empty string rather than `Invalid Date`.
 */
export function formatSearchTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';

  return new Intl.DateTimeFormat('fa-IR', {
    dateStyle: 'short',
    timeStyle: 'short',
  }).format(date);
}

/**
 * Splits a snippet into plain-text segments, marking which are matches.
 *
 * This is the ONLY sanctioned way to render highlights: the component maps segments to
 * text nodes and wraps the marked ones, so no snippet ever becomes markup. Ranges
 * arrive sorted and merged from the server; out-of-range values are clamped here rather
 * than trusted, because a bad offset would silently drop text from the display.
 */
export function splitSnippet(
  snippet: string,
  highlights: readonly SearchHighlight[]
): Array<{ text: string; match: boolean }> {
  if (!snippet) return [];
  if (highlights.length === 0) return [{ text: snippet, match: false }];

  const segments: Array<{ text: string; match: boolean }> = [];
  let cursor = 0;

  for (const range of highlights) {
    const start = Math.max(0, Math.min(range.start, snippet.length));
    const end = Math.max(start, Math.min(range.end, snippet.length));

    if (start > cursor) {
      segments.push({ text: snippet.slice(cursor, start), match: false });
    }

    if (end > start) {
      segments.push({ text: snippet.slice(start, end), match: true });
    }

    cursor = Math.max(cursor, end);
  }

  if (cursor < snippet.length) {
    segments.push({ text: snippet.slice(cursor), match: false });
  }

  return segments;
}
