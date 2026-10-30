import { BadRequestException, ConflictException, HttpException, HttpStatus, NotFoundException, ServiceUnavailableException } from '@nestjs/common';

/**
 * PHASE 8.2: the pricing domain's refusals, as data.
 *
 * WHY A DOMAIN ERROR TYPE AND NOT AN HttpException AT THE POINT OF FAILURE. The
 * engine, the version selector and the money helpers are PURE: they are the part
 * of this phase that has to be reproducible from a snapshot, and a pure function
 * that throws Nest exceptions is a function that cannot be tested without a
 * request. So the domain throws `PricingError` with a stable code, and exactly
 * one place (`toHttpException`, used by the services) decides what a code means
 * over HTTP.
 *
 * EVERY CODE IS MACHINE-READABLE AND PUBLIC-SAFE. None of them carries a price,
 * an internal rule or a tenant's identity in its message: a caller that is
 * refused learns WHY it was refused and nothing else (§11).
 */
export const PRICING_ERROR_CODES = [
  // The switch, and the deployment.
  'PRICING_DISABLED',
  'PRICING_NOT_CONFIGURED',
  // The catalogue, the version, the period.
  'PRICING_CATALOG_NOT_FOUND',
  'PRICING_VERSION_NOT_FOUND',
  'PRICING_VERSION_NOT_PUBLISHED',
  'PRICING_VERSION_EXPIRED',
  'PRICING_VERSION_NOT_EFFECTIVE',
  'PRICING_VERSION_ARCHIVED',
  'PRICING_VERSION_AMBIGUOUS',
  'PRICING_VERSION_OVERLAP',
  'PRICING_VERSION_NOT_EDITABLE',
  'PRICING_VERSION_INCOMPLETE',
  'PRICING_VERSION_NOT_EMPTY',
  'PRICING_MIXED_RECURRENCE',
  // The request.
  'PRICING_PACKAGE_NOT_FOUND',
  'PRICING_MODULE_NOT_FOUND',
  'PRICING_SERVICE_NOT_FOUND',
  'PRICING_SUPPORT_NOT_FOUND',
  'PRICING_ITEM_NOT_FOUND',
  'PRICING_DUPLICATE_SELECTION',
  'PRICING_ITEM_KIND_MISMATCH',
  'PRICING_DEPENDENCY_UNSATISFIED',
  'PRICING_USER_COUNT_INVALID',
  'PRICING_USER_COUNT_OUT_OF_RANGE',
  'PRICING_CONTRACT_TERM_INVALID',
  'PRICING_SELECTION_LIMIT_EXCEEDED',
  // Money.
  'PRICING_PRECISION_VIOLATION',
  'PRICING_ROUNDING_UNSUPPORTED',
  'PRICING_AMOUNT_INVALID',
  // Currency.
  'PRICING_CURRENCY_UNSUPPORTED',
  'PRICING_CURRENCY_DISABLED',
  'PRICING_CURRENCY_MISMATCH',
  // Configuration rows.
  'PRICING_DISCOUNT_INVALID',
  'PRICING_TAX_INVALID',
  // Commercial records.
  'PRICING_ESTIMATE_NOT_FOUND',
  'PRICING_REVISION_CONFLICT',
] as const;

export type PricingErrorCode = (typeof PRICING_ERROR_CODES)[number];

/**
 * The status each refusal answers with.
 *
 * `404` is used for anything whose EXISTENCE must not leak — an unknown code and
 * another tenant's catalogue are the same answer on purpose (§10/§11).
 */
const STATUS_BY_CODE: Record<PricingErrorCode, number> = {
  PRICING_DISABLED: HttpStatus.SERVICE_UNAVAILABLE,
  PRICING_NOT_CONFIGURED: HttpStatus.SERVICE_UNAVAILABLE,
  PRICING_CATALOG_NOT_FOUND: HttpStatus.NOT_FOUND,
  PRICING_VERSION_NOT_FOUND: HttpStatus.NOT_FOUND,
  PRICING_ESTIMATE_NOT_FOUND: HttpStatus.NOT_FOUND,
  PRICING_PACKAGE_NOT_FOUND: HttpStatus.NOT_FOUND,
  PRICING_MODULE_NOT_FOUND: HttpStatus.NOT_FOUND,
  PRICING_SERVICE_NOT_FOUND: HttpStatus.NOT_FOUND,
  PRICING_SUPPORT_NOT_FOUND: HttpStatus.NOT_FOUND,
  PRICING_ITEM_NOT_FOUND: HttpStatus.NOT_FOUND,
  PRICING_VERSION_AMBIGUOUS: HttpStatus.CONFLICT,
  PRICING_VERSION_OVERLAP: HttpStatus.CONFLICT,
  PRICING_VERSION_NOT_EDITABLE: HttpStatus.CONFLICT,
  PRICING_VERSION_INCOMPLETE: HttpStatus.CONFLICT,
  PRICING_VERSION_NOT_EMPTY: HttpStatus.CONFLICT,
  PRICING_REVISION_CONFLICT: HttpStatus.CONFLICT,
  PRICING_VERSION_NOT_PUBLISHED: HttpStatus.CONFLICT,
  PRICING_VERSION_EXPIRED: HttpStatus.CONFLICT,
  PRICING_VERSION_NOT_EFFECTIVE: HttpStatus.CONFLICT,
  PRICING_VERSION_ARCHIVED: HttpStatus.CONFLICT,
  PRICING_MIXED_RECURRENCE: HttpStatus.CONFLICT,
  PRICING_CURRENCY_MISMATCH: HttpStatus.CONFLICT,
  PRICING_CURRENCY_DISABLED: HttpStatus.CONFLICT,
  PRICING_DEPENDENCY_UNSATISFIED: HttpStatus.UNPROCESSABLE_ENTITY,
  PRICING_USER_COUNT_OUT_OF_RANGE: HttpStatus.UNPROCESSABLE_ENTITY,
  PRICING_ITEM_KIND_MISMATCH: HttpStatus.UNPROCESSABLE_ENTITY,
  PRICING_DUPLICATE_SELECTION: HttpStatus.UNPROCESSABLE_ENTITY,
  PRICING_DISCOUNT_INVALID: HttpStatus.UNPROCESSABLE_ENTITY,
  PRICING_TAX_INVALID: HttpStatus.UNPROCESSABLE_ENTITY,
  PRICING_PRECISION_VIOLATION: HttpStatus.UNPROCESSABLE_ENTITY,
  PRICING_AMOUNT_INVALID: HttpStatus.UNPROCESSABLE_ENTITY,
  PRICING_USER_COUNT_INVALID: HttpStatus.BAD_REQUEST,
  PRICING_CONTRACT_TERM_INVALID: HttpStatus.BAD_REQUEST,
  PRICING_SELECTION_LIMIT_EXCEEDED: HttpStatus.BAD_REQUEST,
  PRICING_CURRENCY_UNSUPPORTED: HttpStatus.BAD_REQUEST,
  PRICING_ROUNDING_UNSUPPORTED: HttpStatus.BAD_REQUEST,
};

export class PricingError extends Error {
  constructor(
    readonly code: PricingErrorCode,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'PricingError';
  }
}

export function isPricingError(error: unknown): error is PricingError {
  return error instanceof PricingError;
}

/** The payload shape `StandardExceptionFilter` reports unchanged (code/message/details). */
export function toHttpException(error: unknown): HttpException {
  if (!isPricingError(error)) {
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
    case HttpStatus.BAD_REQUEST:
      return new BadRequestException(payload);
    default:
      return new HttpException(payload, status);
  }
}

/** For the specs: the status a code answers with, without importing Nest's table twice. */
export function statusForCode(code: PricingErrorCode): number {
  return STATUS_BY_CODE[code];
}
