import { Controller, Header, HttpCode, Post } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Public } from '../decorators/public.decorator';
import { CaptchaService } from './captcha.service';

/**
 * THE LOGIN CAPTCHA'S ONLY PUBLIC SURFACE — issue a challenge.
 *
 * The response carries exactly two usable things: the challenge's public id and its rendered
 * image. It never carries the answer, a hash of the answer, or anything about how the record is
 * stored; `no-store` keeps an intermediate cache from serving a stale image whose challenge the
 * server already retired.
 *
 * THE IMAGE IS A PNG DATA URL, NOT AN SVG DOCUMENT (see `./challenge-image`). It used to be an SVG
 * whose `<text>` elements spelled the answer, which made `POST /auth/captcha/challenge` a way to
 * READ the challenge instead of to solve it. A raster leaves nothing to read; the corresponding
 * browser-side change is that the login form sets `src` on an `<img>` rather than injecting markup.
 */
@ApiTags('Auth')
@Controller('auth/captcha')
export class CaptchaController {
  constructor(private readonly captcha: CaptchaService) {}

  @Public()
  @Post('challenge')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store, no-cache, must-revalidate')
  @ApiOperation({ summary: 'Issue a one-time visual login challenge' })
  @ApiResponse({ status: 200, description: 'Challenge id and its rendered image' })
  @ApiResponse({ status: 429, description: 'Too many requests (per-IP rate limit)' })
  @ApiResponse({ status: 503, description: 'Challenge store temporarily unavailable' })
  issue() {
    return this.captcha.createChallenge();
  }
}
