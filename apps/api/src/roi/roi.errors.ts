import {
  BadRequestException,
  HttpException,
  HttpStatus,
  UnprocessableEntityException,
} from '@nestjs/common';

/**
 * PHASE 8.3: the ROI domain's refusals, as data.
 *
 * WHY A DOMAIN ERROR TYPE AND NOT AN HttpException AT THE POINT OF FAILURE. The calculator,
 * the validators and the money helpers are PURE — the part of this phase that has to be
 * reproducible from a request alone — and a pure function that throws Nest exceptions is a
 * function that cannot be tested without a request. So the domain throws `RoiError` with a
 * stable code, and exactly one place (`toHttpException`, used by the service) decides what a
 * code means over HTTP.
 *
 * IT IS A SEPARATE VOCABULARY FROM `PricingError` ON PURPOSE. An ROI refusal that reported
 * `PRICING_AMOUNT_INVALID` would tell the caller that Aria's price list had a problem when
 * in fact the caller's own savings estimate did, and would put `PRICING_*` codes in a public
 * response for a route that never prices anything when pricing is switched off (§3).
 */

export const ROI_ERROR_CODES = [
  // The request's shape, before anything is calculated.
  'ROI_INPUT_INVALID',
  'ROI_LIMIT_EXCEEDED',
  'ROI_EVALUATION_PERIOD_INVALID',
  'ROI_SCENARIO_RATE_INVALID',
  // A number that is not a number, exactly.
  'ROI_PRECISION_VIOLATION',
  'ROI_AMOUNT_INVALID',
  'ROI_RATE_INVALID',
  'ROI_HOURS_INVALID',
  'ROI_QUANTITY_INVALID',
  'ROI_AMOUNT_NEGATIVE',
  'ROI_RATE_OUT_OF_RANGE',
  'ROI_HOURS_OUT_OF_RANGE',
  'ROI_QUANTITY_OUT_OF_RANGE',
  'ROI_ROUNDING_UNSUPPORTED',
  // Currency.
  'ROI_CURRENCY_UNSUPPORTED',
  'ROI_CURRENCY_MISMATCH',
  // The benefit model.
  'ROI_NO_BENEFIT_INPUT',
  'ROI_DUPLICATE_BENEFIT_CODE',
  'ROI_BENEFIT_OVERLAP',
  'ROI_LABOR_OVERLAP_UNACKNOWLEDGED',
  'ROI_REWORK_BASIS_REQUIRED',
  'ROI_REWORK_BASIS_AMBIGUOUS',
  'ROI_PERIOD_AMBIGUOUS',
  'ROI_COST_OVERLAP',
  'ROI_COST_BASIS_INVALID',
] as const;

export type RoiErrorCode = (typeof ROI_ERROR_CODES)[number];

/**
 * The status each refusal answers with.
 *
 * THERE IS NO 404 AND NO 403 HERE, and that is deliberate. The ROI route is public, it
 * reads no tenant's data and it addresses no record, so there is nothing whose
 * EXISTENCE could leak: a refusal is always about the body the caller sent (400/422) or
 * about a deployment capability (503, raised by the pricing adapter, not here).
 */
const STATUS_BY_CODE: Record<RoiErrorCode, number> = {
  ROI_INPUT_INVALID: HttpStatus.UNPROCESSABLE_ENTITY,
  ROI_LIMIT_EXCEEDED: HttpStatus.BAD_REQUEST,
  ROI_EVALUATION_PERIOD_INVALID: HttpStatus.UNPROCESSABLE_ENTITY,
  ROI_SCENARIO_RATE_INVALID: HttpStatus.UNPROCESSABLE_ENTITY,
  ROI_PRECISION_VIOLATION: HttpStatus.UNPROCESSABLE_ENTITY,
  ROI_AMOUNT_INVALID: HttpStatus.UNPROCESSABLE_ENTITY,
  ROI_RATE_INVALID: HttpStatus.UNPROCESSABLE_ENTITY,
  ROI_HOURS_INVALID: HttpStatus.UNPROCESSABLE_ENTITY,
  ROI_QUANTITY_INVALID: HttpStatus.UNPROCESSABLE_ENTITY,
  ROI_AMOUNT_NEGATIVE: HttpStatus.UNPROCESSABLE_ENTITY,
  ROI_RATE_OUT_OF_RANGE: HttpStatus.UNPROCESSABLE_ENTITY,
  ROI_HOURS_OUT_OF_RANGE: HttpStatus.UNPROCESSABLE_ENTITY,
  ROI_QUANTITY_OUT_OF_RANGE: HttpStatus.UNPROCESSABLE_ENTITY,
  ROI_ROUNDING_UNSUPPORTED: HttpStatus.BAD_REQUEST,
  ROI_CURRENCY_UNSUPPORTED: HttpStatus.BAD_REQUEST,
  ROI_CURRENCY_MISMATCH: HttpStatus.UNPROCESSABLE_ENTITY,
  ROI_NO_BENEFIT_INPUT: HttpStatus.UNPROCESSABLE_ENTITY,
  ROI_DUPLICATE_BENEFIT_CODE: HttpStatus.UNPROCESSABLE_ENTITY,
  ROI_BENEFIT_OVERLAP: HttpStatus.UNPROCESSABLE_ENTITY,
  ROI_LABOR_OVERLAP_UNACKNOWLEDGED: HttpStatus.UNPROCESSABLE_ENTITY,
  ROI_REWORK_BASIS_REQUIRED: HttpStatus.UNPROCESSABLE_ENTITY,
  ROI_REWORK_BASIS_AMBIGUOUS: HttpStatus.UNPROCESSABLE_ENTITY,
  ROI_PERIOD_AMBIGUOUS: HttpStatus.UNPROCESSABLE_ENTITY,
  ROI_COST_OVERLAP: HttpStatus.UNPROCESSABLE_ENTITY,
  ROI_COST_BASIS_INVALID: HttpStatus.UNPROCESSABLE_ENTITY,
};

/**
 * The ROI domain's refusals, as data — the same design PHASE 8.2 used, and for the same
 * reason: the calculator is PURE, so it must not throw Nest exceptions. One place
 * (`toHttpException`, used by the service) decides what a code means over HTTP.
 *
 * EVERY MESSAGE IS PUBLIC-SAFE. A refusal names the FIELD and the RULE, never the
 * customer's other numbers: an error message is the easiest place to leak the input
 * this phase promised not to log (§9/§13).
 */
export class RoiError extends Error {
  constructor(
    readonly code: RoiErrorCode,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'RoiError';
  }
}

export function isRoiError(error: unknown): error is RoiError {
  return error instanceof RoiError;
}

/** The payload shape the platform's exception filter reports unchanged (code/message/details). */
export function toHttpException(error: unknown): HttpException {
  if (!isRoiError(error)) {
    throw error;
  }

  const status = STATUS_BY_CODE[error.code];
  const payload = { code: error.code, message: error.message, details: error.details };

  switch (status) {
    case HttpStatus.UNPROCESSABLE_ENTITY:
      return new UnprocessableEntityException(payload);
    case HttpStatus.BAD_REQUEST:
      return new BadRequestException(payload);
    default:
      return new HttpException(payload, status);
  }
}

/** For the specs: the status a code answers with, without importing Nest's table twice. */
export function statusForCode(code: RoiErrorCode): number {
  return STATUS_BY_CODE[code];
}