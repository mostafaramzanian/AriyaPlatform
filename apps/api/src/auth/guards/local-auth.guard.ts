import {
  ExecutionContext,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { CaptchaService } from '../captcha/captcha.service';

/**
 * THE LOGIN GATE. Every sign-in now answers two questions in a fixed order: the one-time visual
 * challenge FIRST, the credential check second. The order is the security property — an invalid,
 * expired, reused or exhausted challenge never reaches `LocalStrategy.validate`, so the password
 * comparison and the account lockout accounting see only traffic a human already survived.
 */
@Injectable()
export class LocalAuthGuard extends AuthGuard('local') {
  constructor(private readonly captcha: CaptchaService) {
    super();
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<{ body?: Record<string, unknown> }>();
    const outcome = await this.captcha.verify(
      req.body?.captchaChallengeId,
      req.body?.captchaAnswer,
    );
    if (outcome === 'UNAVAILABLE') {
      // Fail closed: a dead challenge store must never become an open login.
      throw new ServiceUnavailableException(
        'در حال حاضر امکان بررسی کد امنیتی وجود ندارد. لطفاً دوباره تلاش کنید.',
      );
    }
    if (outcome === 'GONE') {
      throw new UnauthorizedException(
        'کد امنیتی نامعتبر یا منقضی است. کد جدید دریافت کنید.',
      );
    }
    if (outcome === 'WRONG') {
      throw new UnauthorizedException('کد امنیتی صحیح نیست. لطفاً دوباره تلاش کنید.');
    }
    return super.canActivate(context) as Promise<boolean>;
  }
}
