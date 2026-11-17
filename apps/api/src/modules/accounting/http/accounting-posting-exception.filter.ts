import { ArgumentsHost, Catch, ExceptionFilter } from '@nestjs/common';
import type { Response } from 'express';
import { AccountingPostingError } from '../posting/accounting-posting.errors';

/**
 * Maps the Accounting bounded context's single domain error onto its declared HTTP
 * contract: `code`, `message`, `details`, and the status the error itself declares.
 * Everything not an AccountingPostingError stays on the default 500 path.
 */
@Catch(AccountingPostingError)
export class AccountingPostingExceptionFilter implements ExceptionFilter {
  catch(exception: AccountingPostingError, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    response.status(exception.httpStatus).json({
      statusCode: exception.httpStatus,
      code: exception.code,
      message: exception.message,
      details: exception.details,
    });
  }
}
