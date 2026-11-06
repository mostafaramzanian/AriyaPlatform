/**
 * PHASE SEARCH-CORRESPONDENCE-2: PASSAGE IDENTITY — one letter, several index rows, one card.
 * PHASE SEARCH-CORRESPONDENCE-3 extends the SAME id space with a SECOND passage family — one per searchable
 * attachment file name — without changing a single id the previous phases minted.
 *
 * WHY THIS IS ITS OWN MODULE. Three collaborators need the same three facts and none of them may disagree:
 * the adapter mints passage ids when it projects, it parses them back when it authorizes, it names the whole
 * range when it withdraws, and the operator's reconciliation script re-derives them to check that the index
 * still matches the letters. That script must NOT import the adapter (which pulls Nest, the generated Prisma
 * client and the RBAC service to answer a question about strings), so the arithmetic lives here: pure, small,
 * and importable by anything.
 *
 * A PASSAGE IS NOT AN ENTITY. `#0` always exists — a letter with no readable body still has its metadata — and
 * the body index is positional and derives from the text alone, so re-indexing the same body mints the same
 * ids. That is what makes the projection idempotent rather than cumulative.
 *
 * TWO FAMILIES, ONE NAMESPACE, AND WHY THE SELECTOR IS NOT AN ORDINAL
 * ------------------------------------------------------------------
 * A letter's searchable rows are now:
 *
 *   `${letterId}#0` .. `${letterId}#119`   body/metadata passages — positional, derived from the text;
 *   `${letterId}#a${attachmentId}`         ONE passage per attachment file name.
 *
 * The attachment selector is the ATTACHMENT'S OWN ID, never an array index, and that is a correctness
 * requirement rather than a style choice. An ordinal would make identity depend on `orderBy createdAt` — so a
 * row inserted or removed by an unrelated transaction would renumber every later attachment, and re-indexing
 * would then overwrite one attachment's text with another's (a disclosure, not a glitch). The attachment id is
 * stable for the life of the relation, so `project` is an idempotent upsert by identity, exactly as a body
 * passage is.
 *
 * The two families can never be confused, in either direction, and the `a` is what guarantees it: a body
 * selector is 1–3 digits and an attachment selector starts with `a`, so the sets are disjoint. A body id that
 * looks like an attachment id is therefore impossible rather than merely unlikely — which matters because the
 * adapter FAILS CLOSED on an unparseable id, and a misparse would silently drop an authorization answer.
 */

/**
 * The largest number of passages one letter can produce.
 *
 * DERIVED, NOT GUESSED. `Letter.bodyHtml` is bounded by a DB CHECK at 200 000 characters
 * (`Letter_bodyHtml_len`), extracted text is never longer than the markup it came from, and every window
 * but the last is filled to within `MAX_SEARCH_CONTENT_FIELD_LENGTH` (the platform's own per-row bound), so
 * 100 windows cover the database's maximum with room to spare. The ceiling exists so that removal and
 * reconciliation can name every possible passage id WITHOUT inspecting content; the unit spec pins the
 * arithmetic at the CHECK's limit.
 */
export const MAX_LETTER_SEARCH_CHUNKS = 120;

/** Separator between a letter id and its passage index. It cannot appear in a UUID. */
const LETTER_CHUNK_SEPARATOR = '#';

/**
 * The entity id of one passage of one letter: `${letterId}#${index}`.
 *
 * The `#` also reads as "a fragment of" in a log line, and it never reaches a route: the platform composes the
 * card's href from the AGGREGATE id (`aggregateEntityId`), which is the letter itself.
 */
export function letterChunkEntityId(letterId: string, chunkIndex: number): string {
  return `${letterId}${LETTER_CHUNK_SEPARATOR}${chunkIndex}`;
}

/** A passage id, parsed. `null` for anything this module did not mint — callers fail closed on `null`. */
export function parseLetterChunkEntityId(
  entityId: string
): { letterId: string; chunkIndex: number } | null {
  const at = entityId.lastIndexOf(LETTER_CHUNK_SEPARATOR);
  if (at <= 0 || at === entityId.length - 1) return null;

  const letterId = entityId.slice(0, at);
  const index = entityId.slice(at + 1);

  if (!/^\d{1,3}$/.test(index)) return null;
  // A letter id this module minted contains no whitespace, no separator and no control character. Checked
  // by code unit rather than with a control-character regex, which is both clearer and lint-clean.
  if (letterId.length > 128 || letterId.includes(LETTER_CHUNK_SEPARATOR)) return null;
  for (const char of letterId) {
    if (/\s/.test(char) || char.charCodeAt(0) < 0x20) return null;
  }

  const chunkIndex = Number(index);
  if (chunkIndex >= MAX_LETTER_SEARCH_CHUNKS) return null;

  return { letterId, chunkIndex };
}

/**
 * EVERY passage id one letter can have — what removal and reconciliation both need, and neither can read back.
 *
 * The adapter has no handle on the index (by design: no Core Prisma in a bounded context), so it cannot ask
 * which passages exist. It therefore names the whole possible range and lets the platform's idempotent delete
 * prune: a body that SHRANK cannot leave a stale passage behind, because the tail is always named.
 */
export function letterChunkRemovalIds(letterId: string): string[] {
  const ids: string[] = [];

  for (let index = 0; index < MAX_LETTER_SEARCH_CHUNKS; index += 1) {
    ids.push(letterChunkEntityId(letterId, index));
  }

  return ids;
}

/* ---------------------------------------------------------------------------------------------------------
 * THE ATTACHMENT FAMILY (PHASE SEARCH-CORRESPONDENCE-3)
 * ------------------------------------------------------------------------------------------------------ */

/**
 * The selector marker that makes the two families disjoint.
 *
 * It is a LETTER, and every body selector is a DIGIT, so `parseLetterChunkEntityId` can never accept an
 * attachment id and `parseLetterAttachmentPassageId` can never accept a body id — the disjunction is a
 * property of the alphabets rather than of a length check that a future constant could invalidate.
 */
const ATTACHMENT_PASSAGE_MARKER = 'a';

/**
 * The longest attachment selector this module will accept back. The attachment's own id is a UUID (36
 * characters), so the bound is idle headroom, not a limit: `MAX_SEARCH_ENTITY_ID_LENGTH` is 128 and
 * `letterId (36) + '#' + 'a' + attachmentId (36)` is 74, comfortably inside the platform's own row bound.
 */
const MAX_ATTACHMENT_SELECTOR_LENGTH = 64;

/**
 * `MAX_SEARCH_ENTITY_ID_LENGTH` restated as a local constant.
 *
 * It is NOT imported: this module is loaded by the operator's reconciliation script, which deliberately does
 * not import the platform contract (that would drag `identifier-domains.ts`, `search.constants.ts` and the
 * generated result-identity module into a diagnostic that answers a question about strings). The two values
 * are pinned against each other by `letter-search-passages.spec.ts`, so a future change to the platform bound
 * that this copy missed is a test failure rather than a silent divergence.
 */
const MAX_ENTITY_ID_LENGTH = 128;

/**
 * Is this the owner segment of a passage id this module could have minted?
 *
 * The SAME rule `parseLetterChunkEntityId` already applies, stated once so the two families cannot drift: a
 * bounded length, no second separator, and no whitespace or control character. A UUID satisfies all three.
 */
function isPlausiblePassageOwner(letterId: string): boolean {
  if (letterId.length === 0 || letterId.length > MAX_ENTITY_ID_LENGTH) return false;
  if (letterId.includes(LETTER_CHUNK_SEPARATOR)) return false;

  for (const char of letterId) {
    if (/\s/.test(char) || char.charCodeAt(0) < 0x20) return false;
  }

  return true;
}

/**
 * The entity id of ONE attachment's file-name passage: `${letterId}#a${attachmentId}`.
 *
 * The parent letter comes FIRST for the same reason it does for a body passage — a passage id is read back as
 * "a fragment of the letter named by the leading segment" — and the reconciliation script relies on it
 * (`split_part(sourceId, '#', 1)`). The attachment id follows the marker, so the id itself is the stable
 * mapping back to the authoritative `LetterAttachment` row; the INDEX never carries that id as text, and the
 * row's searchable text is the authorized display name and nothing else.
 */
export function letterAttachmentPassageId(letterId: string, attachmentId: string): string {
  return `${letterId}${LETTER_CHUNK_SEPARATOR}${ATTACHMENT_PASSAGE_MARKER}${attachmentId}`;
}

/** One attachment passage id, parsed. `null` for anything this module did not mint. */
export function parseLetterAttachmentPassageId(
  entityId: string
): { letterId: string; attachmentId: string } | null {
  if (typeof entityId !== 'string' || entityId.length === 0) return null;
  if (entityId.length > MAX_ENTITY_ID_LENGTH) return null;

  const at = entityId.lastIndexOf(LETTER_CHUNK_SEPARATOR);
  if (at <= 0 || at === entityId.length - 1) return null;

  const letterId = entityId.slice(0, at);
  const selector = entityId.slice(at + 1);

  // The marker, then quoted-id characters only. The `+` (not `*`) is what refuses a bare `${letterId}#a`:
  // an id this module mints always names an attachment, so an empty selector is a malformed row, not a
  // passage about "the letter's attachments in general".
  if (!selector.startsWith(ATTACHMENT_PASSAGE_MARKER)) return null;
  if (selector.length > MAX_ATTACHMENT_SELECTOR_LENGTH) return null;
  if (!/^a[0-9A-Za-z-]+$/.test(selector)) return null;

  // A selector like `a12` is a VALID attachment passage and an INVALID body passage, which is exactly the
  // disjointness the marker buys. The letter id is validated by the same rule a body passage uses, so one
  // unparseable owner is unparseable for both families.
  if (!isPlausiblePassageOwner(letterId)) return null;

  return { letterId, attachmentId: selector.slice(ATTACHMENT_PASSAGE_MARKER.length) };
}

/**
 * A passage id of EITHER family, and which family it is.
 *
 * `null` for anything this module did not mint, and every caller must treat `null` as "refuse": the platform
 * asks about ids it READ FROM THE INDEX, so an id that parses as nothing is not evidence of anything and
 * answering it would be inventing an authorization.
 *
 * The body family is tried first because its check is the narrower one (1–3 digits below a ceiling). Order is a
 * readability choice here, not a safety one — the alphabets cannot overlap.
 */
export type LetterSearchPassage =
  | { readonly kind: 'BODY'; readonly letterId: string; readonly chunkIndex: number }
  | { readonly kind: 'ATTACHMENT'; readonly letterId: string; readonly attachmentId: string };

export function parseLetterPassageId(entityId: string): LetterSearchPassage | null {
  const body = parseLetterChunkEntityId(entityId);
  if (body) return { kind: 'BODY', letterId: body.letterId, chunkIndex: body.chunkIndex };

  const attachment = parseLetterAttachmentPassageId(entityId);
  if (attachment) {
    return {
      kind: 'ATTACHMENT',
      letterId: attachment.letterId,
      attachmentId: attachment.attachmentId,
    };
  }

  return null;
}

/**
 * The passage ids of the attachments a caller HAS just read, in the caller's order.
 *
 * ONE PASSAGE PER ATTACHMENT, so this is the whole of what a letter's attachment projection can contain — and
 * it is why "remove this letter's attachment passages" is expressible at all: the adapter reads no index, so
 * it can only name ids it can DERIVE, and the attachment ids are the derivation. A passage for an attachment
 * that no longer exists is not derivable and therefore not named here; `reconcile-correspondence-letter-
 * search.ts` detects that case, deliberately, because guessing an id to delete is worse than reporting one.
 */
export function letterAttachmentPassageIds(
  letterId: string,
  attachmentIds: readonly string[]
): string[] {
  return attachmentIds
    .filter((id): id is string => typeof id === 'string' && id.length > 0)
    .map((attachmentId) => letterAttachmentPassageId(letterId, attachmentId));
}
