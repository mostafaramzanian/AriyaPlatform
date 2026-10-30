import {
  BadRequestException,
  ConflictException,
  HttpStatus,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  COMMERCIAL_DOCUMENT_ERROR_CODES,
  CommercialDocumentError,
  isCommercialDocumentError,
  statusForCode,
  toHttpException,
  type CommercialDocumentErrorCode,
} from './commercial-document.errors';

/**
 * PHASE 8.4 §16 — DOMAIN TESTS: the refusal vocabulary.
 *
 * TWO PROPERTIES ARE ASSERTED, and both exist to stop a specific accident:
 *
 *  1. EVERY CODE HAS A STATUS. A code missing from the map would answer `undefined` and a domain
 *     refusal would become a 500 — the kind of failure that looks like a server bug and hides the
 *     real reason from the caller.
 *  2. THE STATUS IS THE INTENDED ONE. `404` for anything whose existence must not leak, `409` for a
 *     state conflict, `503` for a capability this deployment does not have (no font, no renderer, no
 *     storage). A document workflow that answered `500` for "the renderer is not installed" would
 *     page an engineer instead of telling an operator what to configure.
 */

describe('PHASE 8.4 errors — every refusal maps to a status', () => {
  it('gives every code a defined status', () => {
    for (const code of COMMERCIAL_DOCUMENT_ERROR_CODES) {
      const status = statusForCode(code);
      expect(Number.isInteger(status)).toBe(true);
      expect(status).toBeGreaterThanOrEqual(400);
      expect(status).toBeLessThan(600);
    }
  });

  it('answers 404 for anything whose existence must not leak, and 409 for a state conflict', () => {
    expect(statusForCode('DOCUMENT_NOT_FOUND')).toBe(HttpStatus.NOT_FOUND);
    expect(statusForCode('DOCUMENT_SNAPSHOT_NOT_FOUND')).toBe(HttpStatus.NOT_FOUND);
    expect(statusForCode('DOCUMENT_TRANSITION_NOT_ALLOWED')).toBe(HttpStatus.CONFLICT);
    expect(statusForCode('DOCUMENT_ALREADY_ISSUED')).toBe(HttpStatus.CONFLICT);
    expect(statusForCode('DOCUMENT_EXPIRED')).toBe(HttpStatus.CONFLICT);
    expect(statusForCode('DOCUMENT_NOT_EDITABLE')).toBe(HttpStatus.CONFLICT);
  });

  it('answers 503 for a capability the deployment is missing, never 500', () => {
    expect(statusForCode('PDF_FONT_NOT_CONFIGURED')).toBe(HttpStatus.SERVICE_UNAVAILABLE);
    expect(statusForCode('PDF_RENDERER_UNAVAILABLE')).toBe(HttpStatus.SERVICE_UNAVAILABLE);
    expect(statusForCode('PDF_STORAGE_FAILED')).toBe(HttpStatus.SERVICE_UNAVAILABLE);
    expect(statusForCode('DOCUMENT_NUMBER_ALLOCATION_FAILED')).toBe(HttpStatus.SERVICE_UNAVAILABLE);
  });

  it('answers 422 for content a caller must fix, and 400 for a shape this system does not define', () => {
    expect(statusForCode('DOCUMENT_CUSTOMER_INCOMPLETE')).toBe(HttpStatus.UNPROCESSABLE_ENTITY);
    expect(statusForCode('DOCUMENT_VALIDITY_INVALID')).toBe(HttpStatus.UNPROCESSABLE_ENTITY);
    expect(statusForCode('DOCUMENT_SNAPSHOT_INVALID')).toBe(HttpStatus.UNPROCESSABLE_ENTITY);
    expect(statusForCode('DOCUMENT_TYPE_UNKNOWN')).toBe(HttpStatus.BAD_REQUEST);
  });
});

describe('PHASE 8.4 errors — the HTTP translation', () => {
  const codes: CommercialDocumentErrorCode[] = [
    'DOCUMENT_NOT_FOUND',
    'DOCUMENT_TRANSITION_NOT_ALLOWED',
    'DOCUMENT_CUSTOMER_INCOMPLETE',
    'DOCUMENT_TYPE_UNKNOWN',
    'PDF_FONT_NOT_CONFIGURED',
  ];

  it('translates each code to its exception class, carrying code/message/details unchanged', () => {
    const expected = [
      NotFoundException,
      ConflictException,
      UnprocessableEntityException,
      BadRequestException,
      ServiceUnavailableException,
    ];

    codes.forEach((code, index) => {
      const error = new CommercialDocumentError(code, `${code} happened`, { documentId: 'doc-1' });
      const http = toHttpException(error);
      expect(http).toBeInstanceOf(expected[index]);
      expect(http.getResponse()).toEqual({
        code,
        message: `${code} happened`,
        details: { documentId: 'doc-1' },
      });
    });
  });

  it('rethrows anything that is not a domain refusal, so a real bug is not disguised as a 409', () => {
    const boom = new Error('connection reset');
    expect(() => toHttpException(boom)).toThrow(boom);
    expect(isCommercialDocumentError(boom)).toBe(false);
    expect(isCommercialDocumentError(new CommercialDocumentError('DOCUMENT_NOT_FOUND', 'x'))).toBe(true);
  });
});
