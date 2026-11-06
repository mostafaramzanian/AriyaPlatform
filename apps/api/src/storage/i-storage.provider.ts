/**
 * Phase 49G-5: options for a signed, short-lived download URL.
 *
 * All three are hints the CALLER already holds server-side. None of them is ever
 * taken from a request payload: `fileName`/`mimeType` come from the database row that
 * was written at upload time, so a client cannot influence the response headers a
 * signed URL will produce.
 */
export interface SignedUrlOptions {
  /** Already-sanitized basename, used for a safe Content-Disposition. */
  fileName?: string;
  /** Stored MIME type, used for a pinned Content-Type. */
  mimeType?: string;
  /** Requested lifetime. Implementations MUST clamp this to a bounded range. */
  expirySeconds?: number;
}

/**
 * PHASE SEARCH-CORRESPONDENCE-4: options for reading an object's BYTES on the server.
 *
 * Both values are HARD BOUNDS rather than hints, and that is the whole difference between this call and
 * `getUrl`: a signed URL hands a bounded credential to a browser, while this hands an unbounded amount of
 * content to the process. Everything that reads a file must therefore be able to say, up front, how much
 * it is willing to hold and how long it is willing to wait.
 */
export interface ObjectReadOptions {
  /** Refuse an object larger than this. Defaults to `DEFAULT_OBJECT_READ_BYTES`, capped at `MAX_OBJECT_READ_BYTES`. */
  maxBytes?: number;
  /** Abort the read (and destroy the stream) after this many milliseconds. Capped at `MAX_OBJECT_READ_TIMEOUT_MS`. */
  timeoutMs?: number;
}

/** The default per-read ceiling: large enough for a text-bearing attachment, small enough to hold in memory. */
export const DEFAULT_OBJECT_READ_BYTES = 512 * 1024;

/**
 * The hard ceiling for ANY single server-side read.
 *
 * NOT a product limit: it is the bound past which a caller must not be allowed to make this process hold a
 * whole object in memory. A caller that needs more must say so here, deliberately, in a reviewed edit.
 */
export const MAX_OBJECT_READ_BYTES = 4 * 1024 * 1024;

/** The default wall-clock budget for one read. */
export const DEFAULT_OBJECT_READ_TIMEOUT_MS = 5_000;

/** The hard wall-clock budget for one read. */
export const MAX_OBJECT_READ_TIMEOUT_MS = 15_000;

/**
 * The object is not there — a distinct condition from "the store is unreachable".
 *
 * The distinction is load-bearing for every caller: a missing object is a permanent state that must NOT be
 * retried forever and must never be reported as a transient failure, while an unreachable store is exactly
 * the opposite. Folding them together is how "file gone" silently becomes "try again" — or, worse,
 * "index nothing and call it done".
 */
export class StorageObjectMissingError extends Error {
  constructor(readonly key: string) {
    super('Storage object is missing');
    this.name = 'StorageObjectMissingError';
  }
}

/** The object exists but is larger than the caller's declared bound. */
export class StorageObjectTooLargeError extends Error {
  constructor(
    readonly key: string,
    readonly maxBytes: number
  ) {
    super('Storage object exceeds the declared read bound');
    this.name = 'StorageObjectTooLargeError';
  }
}

/** The read did not finish inside its declared budget. */
export class StorageReadTimeoutError extends Error {
  constructor(
    readonly key: string,
    readonly timeoutMs: number
  ) {
    super('Storage read exceeded its declared budget');
    this.name = 'StorageReadTimeoutError';
  }
}

export interface IStorageProvider {
  upload(key: string, buffer: Buffer, contentType?: string): Promise<string>;
  /**
   * Returns a URL a browser can actually fetch.
   *
   * Implementations must not require the bucket to be public: the contract is a
   * short-lived credential-free URL, not a permanent public path.
   */
  getUrl(key: string, options?: SignedUrlOptions): Promise<string>;
  delete(key: string): Promise<boolean>;
  /**
   * PHASE SEARCH-CORRESPONDENCE-4: reads an object's BYTES, server-side, under a declared bound.
   *
   * WHY THIS IS A CONTRACT METHOD AND NOT AN AD-HOC CALL TO THE OBJECT STORE. The rule this phase must not
   * break is that nothing constructs a storage path, a URL or an object-store client outside the approved
   * abstraction: the key is sanitized by the SAME rule `upload`/`getUrl` apply (`sanitizeKey`), so a stored
   * row still cannot be turned into a traversal, and the bucket and credentials stay the provider's private
   * business. A caller holding only an `IStorageProvider` cannot reach any object the abstraction would not
   * itself address.
   *
   * THIS METHOD IS NOT AN AUTHORIZATION BOUNDARY. Like `getUrl`, handing it a key IS the grant — it is
   * deliberately dumb, and every caller must have decided *before* calling it that the actor may read this
   * object. Search re-derives that decision from the authoritative rows on every query and never reads bytes
   * at query time at all.
   *
   * FAILURES THAT MUST BE DISTINGUISHABLE, and are: `StorageObjectMissingError` (gone),
   * `StorageObjectTooLargeError` (over the declared bound), `StorageReadTimeoutError` (over the declared
   * budget). Anything else is an infrastructure failure and must propagate as one.
   */
  readObject(key: string, options?: ObjectReadOptions): Promise<Buffer>;
}
