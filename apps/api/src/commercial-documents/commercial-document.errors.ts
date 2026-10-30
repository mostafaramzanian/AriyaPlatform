import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';

/**
 * PHASE 8.4: the commercial-document domain's refusals, as data.
 *
 * WHY A DOMAIN ERROR TYPE AND NOT AN HttpException AT THE POINT OF FAILURE. The lifecycle, the
 * numbering formatter, the document view and the print template are PURE — the part of this phase
 * that has to be reproducible from a stored document alone — and a pure function that throws Nest
 * exceptions is a function that cannot be tested without a request. So the domain throws
 * `CommercialDocumentError` with a stable code, and exactly one place (`toHttpException`, used by the
 * service) decides what a code means over HTTP.
 *
 * IT IS A SEPARATE VOCABULARY FROM `PricingError` AND `RoiError` ON PURPOSE. A document refusal that
 * reported `PRICING_VERSION_NOT_PUBLISHED` would put the price list's vocabulary in a response about
 * a *document*, and would make the same code mean two things to whoever reads a log (§11).
 *
 * NONE OF THESE CODES CARRIES AN AMOUNT, A CUSTOMER'S IDENTITY OR A TENANT'S ID IN ITS MESSAGE.
 */

export const COMMERCIAL_DOCUMENT_ERROR_CODES = [
  // The document type and the lifecycle (§2, §5).
  'DOCUMENT_TYPE_UNKNOWN',
  'DOCUMENT_STATUS_UNKNOWN',
  'DOCUMENT_STATUS_UNCHANGED',
  'DOCUMENT_TRANSITION_NOT_ALLOWED',
  'DOCUMENT_EXPIRED',
  'DOCUMENT_NOT_FOUND',
  'DOCUMENT_NOT_EDITABLE',
  'DOCUMENT_ALREADY_ISSUED',
  'DOCUMENT_NOT_ISSUED',
  'DOCUMENT_ALREADY_REPLACED',
  'DOCUMENT_REPLACEMENT_TYPE_MISMATCH',
  // The pricing snapshot the document must be built from (§4).
  'DOCUMENT_SNAPSHOT_NOT_FOUND',
  'DOCUMENT_SNAPSHOT_INVALID',
  'DOCUMENT_SNAPSHOT_CURRENCY_INVALID',
  // The document's own content (§9, §10).
  'DOCUMENT_CUSTOMER_INCOMPLETE',
  'DOCUMENT_VALIDITY_INVALID',
  'DOCUMENT_LINE_LIMIT_EXCEEDED',
  'DOCUMENT_REVISION_CONFLICT',
  // Numbering (§6).
  'DOCUMENT_NUMBER_SCHEME_INVALID',
  'DOCUMENT_NUMBER_CONFLICT',
  'DOCUMENT_NUMBER_ALLOCATION_FAILED',
  // The rendered artifact (§7, §8).
  'PDF_FONT_NOT_CONFIGURED',
  'PDF_RENDERER_UNAVAILABLE',
  'PDF_RENDER_FAILED',
  'PDF_STORAGE_FAILED',
  'PDF_ARTIFACT_MISSING',
] as const;

export type CommercialDocumentErrorCode = (typeof COMMERCIAL_DOCUMENT_ERROR_CODES)[number];

/**
 * The status each refusal answers with.
 *
 * `404` IS USED FOR ANYTHING WHOSE EXISTENCE MUST NOT LEAK: another tenant's document and a document
 * id that does not exist are the same answer, exactly as PHASE 8.2 answered for price lists (§11).
 * `409` is the lifecycle's own status — a state conflict, not a malformed request — and `503` is
 * reserved for a deployment capability that is missing (no font, no renderer, no storage), because
 * none of those is the caller's fault and all of them are fixable by an operator.
 */
const STATUS_BY_CODE: Record<CommercialDocumentErrorCode, number> = {
  DOCUMENT_TYPE_UNKNOWN: HttpStatus.BAD_REQUEST,
  DOCUMENT_NUMBER_SCHEME_INVALID: HttpStatus.BAD_REQUEST,
  DOCUMENT_STATUS_UNKNOWN: HttpStatus.UNPROCESSABLE_ENTITY,
  DOCUMENT_STATUS_UNCHANGED: HttpStatus.CONFLICT,
  DOCUMENT_TRANSITION_NOT_ALLOWED: HttpStatus.CONFLICT,
  DOCUMENT_EXPIRED: HttpStatus.CONFLICT,
  DOCUMENT_NOT_FOUND: HttpStatus.NOT_FOUND,
  DOCUMENT_SNAPSHOT_NOT_FOUND: HttpStatus.NOT_FOUND,
  DOCUMENT_NOT_EDITABLE: HttpStatus.CONFLICT,
  DOCUMENT_ALREADY_ISSUED: HttpStatus.CONFLICT,
  DOCUMENT_NOT_ISSUED: HttpStatus.CONFLICT,
  DOCUMENT_ALREADY_REPLACED: HttpStatus.CONFLICT,
  DOCUMENT_REPLACEMENT_TYPE_MISMATCH: HttpStatus.UNPROCESSABLE_ENTITY,
  DOCUMENT_REVISION_CONFLICT: HttpStatus.CONFLICT,
  DOCUMENT_NUMBER_CONFLICT: HttpStatus.CONFLICT,
  DOCUMENT_NUMBER_ALLOCATION_FAILED: HttpStatus.SERVICE_UNAVAILABLE,
  DOCUMENT_SNAPSHOT_INVALID: HttpStatus.UNPROCESSABLE_ENTITY,
  DOCUMENT_SNAPSHOT_CURRENCY_INVALID: HttpStatus.UNPROCESSABLE_ENTITY,
  DOCUMENT_CUSTOMER_INCOMPLETE: HttpStatus.UNPROCESSABLE_ENTITY,
  DOCUMENT_VALIDITY_INVALID: HttpStatus.UNPROCESSABLE_ENTITY,
  DOCUMENT_LINE_LIMIT_EXCEEDED: HttpStatus.UNPROCESSABLE_ENTITY,
  PDF_FONT_NOT_CONFIGURED: HttpStatus.SERVICE_UNAVAILABLE,
  PDF_RENDERER_UNAVAILABLE: HttpStatus.SERVICE_UNAVAILABLE,
  PDF_STORAGE_FAILED: HttpStatus.SERVICE_UNAVAILABLE,
  PDF_RENDER_FAILED: HttpStatus.INTERNAL_SERVER_ERROR,
  PDF_ARTIFACT_MISSING: HttpStatus.NOT_FOUND,
};

export class CommercialDocumentError extends Error {
  constructor(
    readonly code: CommercialDocumentErrorCode,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'CommercialDocumentError';
  }
}

export function isCommercialDocumentError(error: unknown): error is CommercialDocumentError {
  return error instanceof CommercialDocumentError;
}

/** The payload shape `StandardExceptionFilter` reports unchanged (code/message/details). */
export function toHttpException(error: unknown): HttpException {
  if (!isCommercialDocumentError(error)) {
    throw error;
  }

  const status = STATUS_BY_CODE[error.code];
  const payload = { code: error.code, message: error.message, details: error.details };

  switch (status) {
    case HttpStatus.NOT_FOUND:
      return new NotFoundException(payload);
    case HttpStatus.CONFLICT:
      return new ConflictException(payload);
    case HttpStatus.SERVICE_UNAVAILABLE:
      return new ServiceUnavailableException(payload);
    case HttpStatus.UNPROCESSABLE_ENTITY:
      return new UnprocessableEntityException(payload);
    case HttpStatus.BAD_REQUEST:
      return new BadRequestException(payload);
    default:
      return new HttpException(payload, status);
  }
}

/** For the specs: the status a code answers with, without importing Nest's table twice. */
export function statusForCode(code: CommercialDocumentErrorCode): number {
  return STATUS_BY_CODE[code];
}
