/**
 * PHASE SEARCH-CORRESPONDENCE-2: PASSAGE IDENTITY — one letter, several index rows, one card.
 * PHASE SEARCH-CORRESPONDENCE-3 extends the SAME id space with a SECOND passage family — one per searchable
 * attachment file name — without changing a single id the previous phases minted.
 * PHASE SEARCH-CORRESPONDENCE-4 extends it a THIRD time — a family of windows per EXTRACTED attachment content
 * — and still changes no id either earlier phase minted.
 *
 * WHY THIS IS ITS OWN MODULE. Three collaborators need the same three facts and none of them may disagree:
 * the adapter mints passage ids when it projects, it parses them back when it authorizes, it names the whole
 * range when it withdraws, and the operator's reconciliation script re-derives them to check that the index
 * still matches the letters. That script must NOT import the adapter (which pulls Nest, the generated Prisma
 * client and the RBAC service to answer a question about strings), so the arithmetic lives here: pure, small,
 * and importable by anything.
 *
 * PHASE SEARCH-CORRESPONDENCE-11 extends it a FIFTH time — ONE passage carrying the letter's OFFICIAL DATE (the
 * Jalali day the organization put on it, `${letterId}#d`) — and again changes no id any earlier phase minted.
 * The five families are `#0..#119` (body/metadata), `#a<attachmentId>` (file name), `#c<attachmentId>_<index>`
 * (extracted content), `#f<archiveEntryId>` (personal folder) and `#d` (official date), and they are disjoint by
 * ALPHABET rather than by length: three different initials, a fixed marker and a digit range.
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
  | { readonly kind: 'ATTACHMENT'; readonly letterId: string; readonly attachmentId: string }
  | {
      readonly kind: 'CONTENT';
      readonly letterId: string;
      readonly attachmentId: string;
      readonly chunkIndex: number;
    }
  | { readonly kind: 'ARCHIVE'; readonly letterId: string; readonly archiveEntryId: string }
  // PHASE SEARCH-CORRESPONDENCE-11: the FIFTH family — one passage per letter, carrying its OFFICIAL DATE. It has
  // no second component at all, because a letter states one date: `DATE` is the only kind whose identity is the
  // letter alone, and that asymmetry is why the selector is the bare marker `d` and not `d<something>`.
  | { readonly kind: 'DATE'; readonly letterId: string };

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

  // PHASE SEARCH-CORRESPONDENCE-4: the third family, tried LAST for the same readability reason the second
  // one is — the alphabets are disjoint, so the order decides nothing about correctness.
  const content = parseLetterContentPassageId(entityId);
  if (content) {
    return {
      kind: 'CONTENT',
      letterId: content.letterId,
      attachmentId: content.attachmentId,
      chunkIndex: content.chunkIndex,
    };
  }

  // PHASE SEARCH-CORRESPONDENCE-7: the fourth family — one passage per PERSONAL ARCHIVE ENTRY, carrying the
  // folder name the archiving user filed the letter under.
  const archive = parseLetterArchivePassageId(entityId);
  if (archive) {
    return {
      kind: 'ARCHIVE',
      letterId: archive.letterId,
      archiveEntryId: archive.archiveEntryId,
    };
  }

  // PHASE SEARCH-CORRESPONDENCE-11: and the FIFTH family, tried last for the same readability reason as the
  // others — the alphabets are disjoint, so the order decides nothing about correctness.
  const date = parseLetterDatePassageId(entityId);
  if (date) return { kind: 'DATE', letterId: date.letterId };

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

/* ---------------------------------------------------------------------------------------------------------
 * THE ATTACHMENT-CONTENT FAMILY (PHASE SEARCH-CORRESPONDENCE-4)
 * ------------------------------------------------------------------------------------------------------ */

/**
 * The largest number of CONTENT passages one attachment may contribute.
 *
 * DERIVED, NOT GUESSED, and derived from the two bounds that already exist rather than from a taste for round
 * numbers: the extractor refuses text longer than `MAX_ATTACHMENT_CONTENT_CHARS`, and a passage holds
 * `LETTER_SEARCH_CHUNK_CHARS` (the platform's own per-field bound, 2 000). 40 windows therefore cover the
 * extractor's ceiling with room to spare, and `attachment-text-extraction.spec.ts` pins the three constants
 * against each other so a future edit to one of them cannot silently leave this one behind.
 *
 * The ceiling exists for the same reason the body family's does: removal and reconciliation must be able to
 * name EVERY possible content passage id WITHOUT reading a file, and a count that could grow with the content
 * would make that impossible.
 */
export const MAX_ATTACHMENT_CONTENT_CHUNKS = 40;

/**
 * The selector marker of the content family.
 *
 * `c`, and the alphabet argument is what makes the three families provably disjoint in BOTH directions: a body
 * selector is 1–3 digits, an attachment-name selector starts with `a`, and a content selector starts with `c`.
 * No parser can accept another family's id, so a misparse — which this module's callers must treat as
 * "refuse" — cannot happen by accident.
 */
const CONTENT_PASSAGE_MARKER = 'c';

/**
 * Separates the attachment id from the passage number inside a content selector: `c<attachmentId>_<index>`.
 *
 * NOT the `#` that separates the letter from the selector: that one is already meaningful to every consumer
 * (`split_part(sourceId, '#', 1)` is how reconciliation and withdrawal find the parent), and a second `#`
 * inside the selector would make a passage id's first segment stop being the letter. `_` cannot appear in a
 * UUID and cannot appear in a body or name selector, so it is a one-way door.
 */
const CONTENT_PASSAGE_INDEX_SEPARATOR = '_';

/**
 * A content selector, parsed back. Deliberately strict: the marker, a bounded id segment, the separator, and
 * 1–3 digits.
 *
 * The `+` (never `*`) on the id segment refuses `#c_0` — a selector with no attachment — because a content
 * passage always names the attachment it was extracted from: without that owner the passage could not be
 * authorized at all, and accepting it would mean minting an id whose authorization answer is undefined.
 */
const CONTENT_SELECTOR_PATTERN = /^c[0-9A-Za-z-]{1,64}_\d{1,3}$/;

/**
 * The entity id of ONE content passage: `${letterId}#c${attachmentId}_${index}`.
 *
 * WHAT THE IDENTITY IS. A content passage is a fragment of a fragment: the parent letter, the attachment
 * relation, and the window of text inside that attachment's bytes. All three are in the id, and the first two
 * are STABLE for the life of the relation — the attachment id is what makes re-indexing an upsert by identity
 * rather than a renumbering, exactly as it is for the file-name family.
 *
 * WHY THERE IS NO CONTENT DIGEST IN THE ID, STATED PLAINLY. A digest would make the id change whenever the
 * bytes changed, which sounds stricter and is in fact worse: the OLD ids would become underivable, so a
 * replaced file could never be pruned — the stale passages would be unnameable, and the stage that must leave
 * nothing behind would leave everything. Identity therefore stays (letter, attachment, window), and a
 * replacement is handled by the two mechanisms that CAN name what they remove: the projection overwrites the
 * windows it re-extracts, and the tail of a now-shorter extraction is pruned by index after the replacement
 * has been written. The attachment's content version is not lost by this — the extracted text IS the version.
 */
export function letterContentPassageId(
  letterId: string,
  attachmentId: string,
  chunkIndex: number
): string {
  return (
    `${letterId}${LETTER_CHUNK_SEPARATOR}${CONTENT_PASSAGE_MARKER}` +
    `${attachmentId}${CONTENT_PASSAGE_INDEX_SEPARATOR}${chunkIndex}`
  );
}

/** The content passages of ONE attachment, `0..count-1`, in order. */
export function letterContentPassageIds(
  letterId: string,
  attachmentId: string,
  count: number
): string[] {
  if (!Number.isFinite(count) || count <= 0) return [];

  const bounded = Math.min(Math.floor(count), MAX_ATTACHMENT_CONTENT_CHUNKS);
  const ids: string[] = [];

  for (let index = 0; index < bounded; index += 1) {
    ids.push(letterContentPassageId(letterId, attachmentId, index));
  }

  return ids;
}

/**
 * EVERY content passage id one attachment COULD have — the whole possible range, `0..MAX-1`.
 *
 * This is what makes a withdrawal expressible without reading the index: the adapter cannot ask which content
 * windows exist (it has no handle on the index, by design), so it names the entire range and lets the
 * platform's idempotent delete prune. A detachment, a soft delete and a per-attachment refresh all use this,
 * and none of them can leave a stale window behind, because the tail is always named.
 */
export function letterContentRemovalIds(letterId: string, attachmentId: string): string[] {
  return letterContentPassageIds(letterId, attachmentId, MAX_ATTACHMENT_CONTENT_CHUNKS);
}

/** The content removal range of MANY attachments at once, in the caller's order. */
export function letterContentRemovalIdsFor(
  letterId: string,
  attachmentIds: readonly string[]
): string[] {
  return attachmentIds
    .filter((id): id is string => typeof id === 'string' && id.length > 0)
    .flatMap((attachmentId) => letterContentRemovalIds(letterId, attachmentId));
}

/** One content passage id, parsed. `null` for anything this module did not mint. */
export function parseLetterContentPassageId(
  entityId: string
): { letterId: string; attachmentId: string; chunkIndex: number } | null {
  if (typeof entityId !== 'string' || entityId.length === 0) return null;
  if (entityId.length > MAX_ENTITY_ID_LENGTH) return null;

  const at = entityId.lastIndexOf(LETTER_CHUNK_SEPARATOR);
  if (at <= 0 || at === entityId.length - 1) return null;

  const letterId = entityId.slice(0, at);
  const selector = entityId.slice(at + 1);

  if (!CONTENT_SELECTOR_PATTERN.test(selector)) return null;

  const split = selector.lastIndexOf(CONTENT_PASSAGE_INDEX_SEPARATOR);
  // `2` is the shortest legal split: `c` + one id character, then the separator. The pattern above already
  // guarantees a non-empty id and at least one digit; this bound is what keeps a separator at either extreme
  // from being read as an index.
  if (split < 2 || split === selector.length - 1) return null;

  const attachmentId = selector.slice(1, split);
  const chunkIndex = Number(selector.slice(split + 1));

  if (!Number.isInteger(chunkIndex)) return null;
  // THE CEILING IS PART OF THE GRAMMAR. A row claiming window 400 of one attachment is not a passage this
  // module could have minted, so it must fail closed rather than be authorized as if it were.
  if (chunkIndex >= MAX_ATTACHMENT_CONTENT_CHUNKS) return null;

  if (!isPlausiblePassageOwner(letterId)) return null;

  return { letterId, attachmentId, chunkIndex };
}

/* ---------------------------------------------------------------------------------------------------------
 * THE PERSONAL-ARCHIVE FAMILY (PHASE SEARCH-CORRESPONDENCE-7)
 * ------------------------------------------------------------------------------------------------------ */

/**
 * The selector marker of the archive family.
 *
 * `f` — "filing" — and the alphabet argument keeps the four families provably disjoint in BOTH directions: a
 * body selector is 1–3 digits, a name selector starts with `a`, a content selector starts with `c`, and this one
 * starts with `f`. No parser can accept another family's id, so a misparse — which every caller must treat as
 * "refuse" — cannot happen by accident.
 */
const ARCHIVE_PASSAGE_MARKER = 'f';

/** Idle headroom, exactly as `MAX_ATTACHMENT_SELECTOR_LENGTH` is: the entry id is a 36-character UUID. */
const MAX_ARCHIVE_SELECTOR_LENGTH = 64;

/**
 * The entity id of ONE personal archive entry: `${letterId}#f${archiveEntryId}`.
 *
 * WHY THE ENTRY, AND NOT THE FOLDER. `LetterArchive` is UNIQUE per (letter, user): re-archiving MOVES the entry
 * to another folder instead of creating a second row, so the entry id is the stable identity of "this letter, in
 * this person's archive". The FOLDER's name is the searchable TEXT and it changes when the user renames the
 * folder — which is why it must not be part of the id: an id derived from the name would make a rename a
 * withdrawal plus a re-creation, and any failure between the two would leave a passage for a folder name the
 * user no longer has. With the entry id, a rename is an ordinary idempotent upsert of the same row.
 *
 * WHY THE PASSAGE IS PER-USER AT ALL, WHEN NO OTHER FAMILY IS. بایگانی is PERSONAL in this domain: the archive
 * entry belongs to exactly one user (`LetterArchive.userId`), the module's own archive list reads
 * `userId: scope.userId`, and two colleagues may file the same letter under unrelated folder names. A single
 * shared passage per letter could therefore only carry a name that some viewers of the letter are not allowed to
 * see. Naming the entry makes the authorizing fact expressible — "is this entry YOURS?" — which is the same
 * shape the attachment families use for "is this file still attached?".
 */
export function letterArchivePassageId(letterId: string, archiveEntryId: string): string {
  return `${letterId}${LETTER_CHUNK_SEPARATOR}${ARCHIVE_PASSAGE_MARKER}${archiveEntryId}`;
}

/** One archive passage id, parsed. `null` for anything this module did not mint. */
export function parseLetterArchivePassageId(
  entityId: string
): { letterId: string; archiveEntryId: string } | null {
  if (typeof entityId !== 'string' || entityId.length === 0) return null;
  if (entityId.length > MAX_ENTITY_ID_LENGTH) return null;

  const at = entityId.lastIndexOf(LETTER_CHUNK_SEPARATOR);
  if (at <= 0 || at === entityId.length - 1) return null;

  const letterId = entityId.slice(0, at);
  const selector = entityId.slice(at + 1);

  // The marker, then quoted-id characters only, and at least one of them: an id this module mints always names
  // an entry, so `#f` alone is a malformed row rather than "the letter's archive in general".
  if (!selector.startsWith(ARCHIVE_PASSAGE_MARKER)) return null;
  if (selector.length > MAX_ARCHIVE_SELECTOR_LENGTH) return null;
  if (!/^f[0-9A-Za-z-]+$/.test(selector)) return null;

  if (!isPlausiblePassageOwner(letterId)) return null;

  return { letterId, archiveEntryId: selector.slice(ARCHIVE_PASSAGE_MARKER.length) };
}

/**
 * The archive passage ids of the entries a caller has just read, in the caller's order.
 *
 * ONE PASSAGE PER ENTRY, so this is the whole of a letter's archive projection — and it is why "remove this
 * letter's archive passages" is expressible without reading the index: the adapter names the ids it can DERIVE
 * from the authoritative rows, and a passage whose entry no longer exists is not derivable, so it is reported by
 * `reconcile-correspondence-letter-search.ts` instead of guessed at.
 */
export function letterArchivePassageIds(
  letterId: string,
  archiveEntryIds: readonly string[]
): string[] {
  return archiveEntryIds
    .filter((id): id is string => typeof id === 'string' && id.length > 0)
    .map((archiveEntryId) => letterArchivePassageId(letterId, archiveEntryId));
}

/* ---------------------------------------------------------------------------------------------------------
 * THE OFFICIAL-DATE FAMILY (PHASE SEARCH-CORRESPONDENCE-11)
 * ------------------------------------------------------------------------------------------------------ */

/**
 * The selector marker of the date family.
 *
 * `d`, and this is the ONLY family whose selector is a BARE mark with nothing after it. The reason is the fact
 * the family describes: a letter has ONE official date, so there is nothing to identify beyond the letter — no
 * attachment, no entry, no window index. `#d` is therefore complete, and `parseLetterDatePassageId` refuses every
 * selector that carries anything else, which is what keeps a hypothetical `${letterId}#d0` from being read as a
 * second date passage of the same letter.
 *
 * DISJOINTNESS, IN BOTH DIRECTIONS, BY ALPHABET: a body selector is 1-3 digits, a name selector starts with `a`,
 * a content selector starts with `c`, an archive selector starts with `f`, and this one IS `d`. No parser accepts
 * another family's id, so a misparse — which every caller must treat as "refuse" — cannot happen by accident.
 */
const DATE_PASSAGE_MARKER = 'd';

/**
 * The entity id of ONE letter's official-date passage: `${letterId}#d`.
 *
 * WHY THE PARENT COMES FIRST AND NOTHING FOLLOWS IT. The parent-first shape is the same one every other family
 * uses, because reconciliation and withdrawal find the owning letter with `split_part(sourceId, '#', 1)` and a
 * passage whose first segment were not the letter would be invisible to both. What follows the `#` is the family
 * mark alone, because the VALUE this passage carries — the date — must never be part of its identity: a letter
 * whose date is CORRECTED would otherwise mint a new id, and the old passage would become unnameable, so the
 * correction would leave a superseded date in the shared index forever. With the stable id, a corrected date is
 * an ordinary idempotent upsert of the same row.
 */
export function letterDatePassageId(letterId: string): string {
  return `${letterId}${LETTER_CHUNK_SEPARATOR}${DATE_PASSAGE_MARKER}`;
}

/** One date passage id, parsed. `null` for anything this module did not mint. */
export function parseLetterDatePassageId(entityId: string): { letterId: string } | null {
  if (typeof entityId !== 'string' || entityId.length === 0) return null;
  if (entityId.length > MAX_ENTITY_ID_LENGTH) return null;

  const at = entityId.lastIndexOf(LETTER_CHUNK_SEPARATOR);
  if (at <= 0 || at === entityId.length - 1) return null;

  const letterId = entityId.slice(0, at);
  const selector = entityId.slice(at + 1);

  // NOT `startsWith`: the selector must be EXACTLY the marker. `#d0` and `#dx` are refused, because this module
  // never mints them and an id it did not mint is not evidence of anything (see `parseLetterPassageId`).
  if (selector !== DATE_PASSAGE_MARKER) return null;

  if (!isPlausiblePassageOwner(letterId)) return null;

  return { letterId };
}

/**
 * EVERY date passage id one letter could have — which is exactly one.
 *
 * A RANGE OF ONE, and it is a range on purpose: `discard` names the whole possible range of every family and lets
 * the platform's idempotent delete prune, because the adapter holds no handle on the index and cannot ask whether
 * the row is there. Naming it unconditionally and letting the delete be inert is the same rule the body family
 * follows with its 120 candidates; the difference is only that this family's worst case is a single no-op.
 */
export function letterDatePassageIds(letterId: string): string[] {
  return [letterDatePassageId(letterId)];
}
