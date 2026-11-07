import { createHash } from 'node:crypto';

/**
 * PHASE HR-SEARCH-5: the CROSS-SOURCE RESULT IDENTITY — the one platform-generic fact that lets two
 * INDEPENDENTLY AUTHORIZED results be recognised as two presentations of the SAME subject.
 *
 * THE PROBLEM, STATED WITHOUT NAMING ANY MODULE
 * ---------------------------------------------
 * Two bounded contexts may each hold a legitimate, independently authorized representation of one
 * subject. Core's `USER` source represents a login ACCOUNT; an HR personnel source represents a
 * RECORD about a person. They are different entities with different owners, different authorizers and
 * different destinations, and NEITHER may be made the authority of the other. But when the same subject
 * is genuinely linked, a global search that returns both cards is showing one person twice.
 *
 * WHAT THIS FILE IS, AND WHAT IT IS NOT
 * -------------------------------------
 * It is a WAY TO SPELL A GROUPING KEY. It is not an identity database, not an account registry, not an
 * authorization grant and not a merge of two rows. The platform never learns who the subject is: it
 * compares two OPAQUE STRINGS that the two sources derived, independently, from their own authoritative
 * data, and it groups equal ones. Nothing else about the subject crosses the boundary.
 *
 * THE TOKEN'S PROPERTIES, EACH ONE A DELIBERATE CHOICE
 * ---------------------------------------------------
 *  * OPAQUE — a SHA-256 digest, so the value is a fingerprint and not a readable identifier. It cannot
 *    be turned back into the account it came from, which is what keeps it safe to carry inside the
 *    server-side composition stage.
 *  * STABLE ACROSS THE TWO REPRESENTATIONS — because it is derived from the SAME ONE FACT on both
 *    sides (the subject's own account id), not from anything either side merely happens to know. This
 *    is the property that makes deduplication a comparison rather than a guess.
 *  * TENANT-SCOPED — the tenant id is INSIDE the digest, so two tenancies that hold the same raw
 *    account id (which is exactly what a per-tenant account numbering scheme produces) derive
 *    different tokens and can never be collapsed into one card. Cross-tenant deduplication is therefore
 *    impossible by construction rather than by a predicate somebody has to remember.
 *  * INDEPENDENT OF EVERY DISPLAYABLE AND EVERY PRIVATE FIELD — no name, no personnel code, no national
 *    code, no phone number, no email and no organization label enters the digest. Two colleagues who
 *    share a name derive different tokens; the same colleague shown under a renamed unit derives the
 *    same one.
 *  * NON-AUTHORIZING — see below. A token proves nothing about access.
 *
 * WHY THE DIGEST IS NOT A SECURITY BOUNDARY, AND WHY THAT IS FINE
 * -------------------------------------------------------------
 * The token is compared only AFTER each result has passed its OWN source's authorization, on the
 * server, and it is never serialized into a response. It is not a capability (it grants no access), it
 * is not a secret (it is derived from an id the sources already hold) and it is not trusted as input
 * (it is never accepted from a query parameter, a projection record or a source's authorization
 * answer). Its single use is equality comparison inside one search request.
 */

/**
 * The character grammar of a namespace. A lowercase, hyphen-separated name — a NAME, never a route, a
 * module id or a business rule.
 */
export const SEARCH_RESULT_IDENTITY_NAMESPACE_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

/** Bound on a namespace. Long enough for a descriptive name, short enough to be a token. */
export const MAX_SEARCH_RESULT_IDENTITY_NAMESPACE_LENGTH = 48;

/**
 * Bound on a derived value. The derivation below produces 43 base64url characters for a 32-byte digest;
 * the bound is a REFUSAL threshold for a value a source computed some other way, not a target.
 */
export const MAX_SEARCH_RESULT_IDENTITY_VALUE_LENGTH = 128;

/**
 * The character grammar of a value: a URL-safe, separator-free token. A space or a bracket would make
 * the value readable text, which is precisely what it must not be.
 */
export const SEARCH_RESULT_IDENTITY_VALUE_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;

/** One opaque grouping key. Two results carrying equal identities present the same subject. */
export interface SearchResultIdentity {
  readonly namespace: string;
  readonly value: string;
}

/**
 * THE NAMESPACE OF THE ONE IDENTITY RELATIONSHIP TWO SOURCES CURRENTLY SPELL TOGETHER.
 *
 * WHAT IT NAMES: a login ACCOUNT that a personnel record has been explicitly linked to. It is the
 * relationship's own name — not a source key (`hr.employee-directory`), not an owner module id (`hr`),
 * not an ORM model or column name, and not a permission. It says nothing about WHO holds the
 * relationship or which module contributes it, which is exactly why it belongs in the contract the two
 * sides share rather than in either side's private code: two sources that must agree on a string cannot
 * each own the string, or a typo on one side would silently stop deduplicating instead of failing.
 *
 * WHO SPELLS IT:
 *  * the platform's own `USER` source, for a login account it re-read and authorized; and
 *  * any contributing source whose entity carries a VALIDATED link to such an account, for the same
 *    account. (HR's employee directory declares it; its `identityRepresentation` is what decides which
 *    of the two cards is shown.)
 *
 * Adding a SECOND namespace is a platform decision, not a module's: it changes what "the same subject"
 * means for the whole result set.
 */
export const SEARCH_RESULT_IDENTITY_PERSON_ACCOUNT = 'person-account';

/**
 * Derives the one opaque token of a subject identity.
 *
 * THE INPUTS ARE THE WHOLE CONTRACT, and each is load-bearing:
 *  * `namespace` — which relationship is being asserted, separating "the same account" from any future
 *    relationship that might coincidentally carry the same raw id;
 *  * `tenantId` — inside the digest, so the token cannot cross a tenancy even for an identical raw id;
 *  * `subjectId` — the authoritative id BOTH sides already hold. The caller passes the SAME fact on both
 *    sides; that is the only way equality can mean identity.
 *
 * A NUL SEPARATOR, NOT A COLON. Both `namespace` and `tenantId` are operator-controlled text, and a
 * printable separator would let two different triples concatenate to the same digest input
 * (`('a-b','c','d')` and `('a','b-c','d')` both read as `a-b:c:d`). NUL cannot appear in either, so the
 * three fields stay three fields.
 */
export function deriveSearchResultIdentity(
  namespace: string,
  tenantId: string,
  subjectId: string
): SearchResultIdentity {
  return {
    namespace,
    value: createHash('sha256')
      .update(`${namespace}\u0000${tenantId}\u0000${subjectId}`, 'utf8')
      .digest('base64url'),
  };
}

/**
 * The grouping key of one identity: namespace and value, joined UNAMBIGUOUSLY.
 *
 * Two results are presentations of the same subject exactly when this key is equal. Each part is
 * prefixed with its own length rather than separated by a bare delimiter, so no pair of distinct
 * identities can produce a colliding key.
 */
export function searchResultIdentityKey(identity: SearchResultIdentity): string {
  return `${identity.namespace.length}:${identity.namespace}${identity.value.length}:${identity.value}`;
}

/**
 * True when the value is a well-formed identity as this contract defines one.
 *
 * Used by the platform to validate what a source PRODUCED and by a source to validate what it is about
 * to hand over. A malformed identity is not repaired and not truncated: the caller drops it.
 */
export function isSearchResultIdentity(value: unknown): value is SearchResultIdentity {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;

  const identity = value as Record<string, unknown>;
  const keys = Object.keys(identity);
  if (keys.length !== 2 || !keys.includes('namespace') || !keys.includes('value')) return false;

  const namespace = identity.namespace;
  const token = identity.value;

  if (
    typeof namespace !== 'string' ||
    namespace.length === 0 ||
    namespace.length > MAX_SEARCH_RESULT_IDENTITY_NAMESPACE_LENGTH ||
    !SEARCH_RESULT_IDENTITY_NAMESPACE_PATTERN.test(namespace)
  ) {
    return false;
  }

  return (
    typeof token === 'string' &&
    token.length <= MAX_SEARCH_RESULT_IDENTITY_VALUE_LENGTH &&
    SEARCH_RESULT_IDENTITY_VALUE_PATTERN.test(token)
  );
}
