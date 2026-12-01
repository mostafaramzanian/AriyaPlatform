/**
 * R2.4 — THE PM→CORRESPONDENCE ATTACHMENT READ PORT.
 *
 * WHY A NEW PORT, AND WHY IT IS THIS SMALL.
 *
 * A dossier package must carry the correspondence attachments that belong to a project, and the
 * correspondence domain owns them: `correspondence_db` holds `LetterAttachment` rows whose
 * `storageKey` points into the same object store the project documents use. ProjectModule must NOT
 * read that database — the architecture boundary specs forbid it, and the ruling is right, because
 * reading another module's tables means re-implementing that module's authorization by hand and
 * getting it wrong slowly.
 *
 * SO THIS PORT ASKS THE DOMAIN. Its one implementation is the bridge
 * (`bridges/project-correspondence`), which calls `CorrespondenceAttachmentService` — the service
 * that already resolves a letter through `CorrespondenceService.visiblePredicateFor`, the ONE
 * visibility rule behind the letter list, the letter detail, the attachment list and the attachment
 * download. A letter the actor may not see therefore yields `null` here, exactly as it yields 404
 * there, and the package records an exclusion instead of an attachment.
 *
 * WHAT IT RETURNS, AND WHY EACH FIELD IS THERE:
 *
 *   • `included` — the bytes, with the metadata the manifest needs (name, MIME type, size) plus the
 *     SHA-256 the SOURCE computed over the bytes it actually read. The package recomputes it over the
 *     bytes it actually writes; the two must agree, which is how a truncation anywhere in the chain
 *     becomes a failure rather than a silently different file.
 *   • `refused` — every attachment that EXISTS and is ELIGIBLE but could not be delivered, with a
 *     frozen reason. This is the difference between "the letter had no attachment" and "the store
 *     could not give us one", and it is never collapsed into an omission: an official package that
 *     quietly drops an attachment because MinIO hiccuped is a false record.
 *
 * THE STORAGE KEY NEVER CROSSES THIS BOUNDARY. The port hands back bytes, not object keys: the key
 * is the domain's private address, and requiring the caller to present one would make every future
 * caller capable of reading any object it can name.
 */
export const PROJECT_CORRESPONDENCE_ATTACHMENTS_READ = 'PROJECT_CORRESPONDENCE_ATTACHMENTS_READ';

/** The hard per-attachment read ceiling the caller declares. Mirrors the object-read contract. */
export interface CorrespondenceAttachmentReadOptions {
  maxBytes: number;
  timeoutMs?: number;
}

export interface CorrespondenceAttachmentBytes {
  /** The source domain's own attachment identity — traceable, and not a storage key. */
  attachmentId: string;
  fileName: string;
  mimeType: string;
  size: number;
  bytes: Buffer;
  /** Computed by the SOURCE over the bytes it read, so the package can prove it wrote the same file. */
  sha256: string;
}

/**
 * The frozen reasons an EXISTING attachment could not be delivered.
 *
 * `CORRESPONDENCE_ATTACHMENT_TOO_LARGE` is a declared bound, not an infrastructure fault; the other
 * two are the store's, and the distinction is what tells an operator whether to widen a limit or to
 * check the object-store.
 */
export type CorrespondenceAttachmentRefusalReason =
  | 'CORRESPONDENCE_ATTACHMENT_MISSING'
  | 'CORRESPONDENCE_ATTACHMENT_TOO_LARGE'
  | 'CORRESPONDENCE_ATTACHMENT_READ_FAILED';

export interface CorrespondenceAttachmentRefusal {
  attachmentId: string;
  fileName: string;
  mimeType: string;
  size: number;
  reason: CorrespondenceAttachmentRefusalReason;
}

export interface LetterAttachmentReadResult {
  /** The letter's own number, so the manifest can trace an attachment back to its source record. */
  letterNumber: string | null;
  included: CorrespondenceAttachmentBytes[];
  refused: CorrespondenceAttachmentRefusal[];
}

export interface ProjectCorrespondenceAttachmentsRead {
  /**
   * The attachments of ONE letter, for an actor who may SEE that letter.
   *
   * `null` means "this actor cannot see this letter (or it does not exist)" — the two are
   * deliberately indistinguishable, exactly as they are on the letter route, so a package cannot be
   * used to probe the existence of correspondence.
   */
  readForLetter(
    userId: string,
    tenantId: string,
    letterId: string,
    options: CorrespondenceAttachmentReadOptions
  ): Promise<LetterAttachmentReadResult | null>;
}
