import {
  Controller,
  Post,
  Body,
  Request,
  UseGuards,
  Get,
  Query,
  HttpCode,
  UseInterceptors,
  Param,
} from '@nestjs/common';
import { Request as ExRequest } from 'express';
import { AuthService } from './auth.service';
import type { JwtSessionUser, LoginRequest } from './auth.types';
import { LocalAuthGuard } from './guards/local-auth.guard';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { RegisterDto } from './dto/register.dto';
import { RefreshTokenDto } from './dto/refresh-token.dto';
import { ForgotPasswordDto } from './dto/forgot-password.dto';
import { ResetPasswordDto } from './dto/reset-password.dto';
import { resolvePasswordResetIdentifier } from './dto/password-reset-identifier';
import { VerifyEmailDto } from './dto/verify-email.dto';
import { ResendVerificationDto } from './dto/resend-verification.dto';
import { Public } from './decorators/public.decorator';
import { CurrentUser } from './decorators/current-user.decorator';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth } from '@nestjs/swagger';
import { BlogResponseInterceptor } from '../modules/cms/blog/blog-response.interceptor';
import { SsoAuthorizationService } from './sso-authorization.service';
import { resolveRememberMeFlag } from './session-lifetime';

@ApiTags('Auth')
@UseInterceptors(BlogResponseInterceptor)
@Controller('auth')
export class AuthController {
  constructor(
    private authService: AuthService,
    private readonly ssoAuthorization: SsoAuthorizationService
  ) {}

  @Public()
  @Post('register')
  @ApiOperation({ summary: 'Register new user' })
  @ApiResponse({ status: 201, description: 'User registered successfully' })
  @ApiResponse({ status: 400, description: 'Invalid input' })
  @ApiResponse({ status: 409, description: 'Email already in use' })
  async register(@Body() createUserDto: RegisterDto) {
    return this.authService.register(createUserDto);
  }

  @Public()
  @UseGuards(LocalAuthGuard)
  @Post('login')
  @ApiOperation({ summary: 'Login with email and password' })
  @ApiResponse({ status: 200, description: 'Login successful' })
  @ApiResponse({ status: 401, description: 'Invalid credentials' })
  @HttpCode(200)
  async login(@Request() req: LoginRequest) {
    const ipAddress = this.getClientIp(req);
    /*
     * "Keep me signed in on this device" arrives in the BODY, and the body is the only place it
     * can arrive: passport's local strategy reads `email`/`password` and nothing else. Before this
     * argument existed, a client could send `rememberMe: true` and be silently ignored — the
     * checkbox on the sign-in page created no tracked session, while the page said it would.
     */
    return this.authService.login(
      req.user,
      ipAddress,
      resolveRememberMeFlag((req.body as Record<string, unknown> | undefined)?.rememberMe)
    );
  }

  /**
   * Where pressing an enterprise provider's button sends the browser.
   *
   * `@Public()` because the visitor has no session yet — that is the whole point of the route.
   * The answer is the provider's authorize URL when an operator configured one, and a truthful
   * "not configured" otherwise; no handshake, no `state`, no redirect is invented here (see
   * `SsoAuthorizationService`).
   */
  @Public()
  @Post('sso/:provider/authorize')
  @ApiOperation({ summary: 'Resolve an SSO provider authorization entry point' })
  @ApiResponse({ status: 200, description: 'Provider configured, or reported as not configured' })
  @ApiResponse({ status: 404, description: 'Unknown provider id' })
  @HttpCode(200)
  ssoAuthorize(@Param('provider') providerId: string) {
    return this.ssoAuthorization.resolve(providerId);
  }

  @Public()
  @Post('refresh')
  @ApiOperation({ summary: 'Refresh access token' })
  @ApiResponse({ status: 200, description: 'Token refreshed' })
  @ApiResponse({ status: 401, description: 'Invalid refresh token' })
  @HttpCode(200)
  async refresh(@Body() body: RefreshTokenDto) {
    return this.authService.refreshTokens(body.refreshToken);
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Post('logout')
  @ApiOperation({ summary: 'Logout current user' })
  @ApiResponse({ status: 200, description: 'Logout successful' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @HttpCode(200)
  async logout(@CurrentUser() user: JwtSessionUser) {
    return this.authService.logout(user.sub);
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Post('logout-all')
  @ApiOperation({ summary: 'Logout all active sessions for the current user' })
  @ApiResponse({ status: 200, description: 'All active sessions revoked' })
  @HttpCode(200)
  async logoutAll(@CurrentUser() user: JwtSessionUser) {
    return this.authService.logoutAll(user.sub);
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Get('sessions')
  @ApiOperation({ summary: 'List active sessions for the current user' })
  @ApiResponse({ status: 200, description: 'Session list' })
  async listSessions(@CurrentUser() user: JwtSessionUser) {
    return this.authService.listSessions(user.sub);
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Post('sessions/:id/revoke')
  @ApiOperation({ summary: 'Revoke one session for the current user' })
  @ApiResponse({ status: 200, description: 'Session revoked' })
  @HttpCode(200)
  async revokeSession(@CurrentUser() user: JwtSessionUser, @Param('id') sessionId: string) {
    return this.authService.revokeSession(user.sub, sessionId);
  }

  @Public()
  @Post('forgot-password')
  @ApiOperation({
    summary: 'Send a six-digit password-reset code to an email address or a mobile number',
  })
  @ApiResponse({
    status: 200,
    description:
      'Always 200: a code was sent if the mailbox exists, and the answer never says which',
  })
  @ApiResponse({ status: 400, description: 'Neither an email address nor a dialable number' })
  @ApiResponse({ status: 429, description: 'Too many requests (per-IP rate limit)' })
  @HttpCode(200)
  async forgotPassword(@Body() body: ForgotPasswordDto) {
    /*
     * The BODY decides the channel, and `resolvePasswordResetIdentifier` is the only place that
     * decision (and its 400s) is written down — so `{ email }`, the contract every existing caller
     * sends, still means exactly what it always meant.
     */
    const identifier = resolvePasswordResetIdentifier(body);
    return identifier.channel === 'sms'
      ? this.authService.requestPasswordResetByPhone(identifier.value)
      : this.authService.requestPasswordReset(identifier.value);
  }

  @Public()
  @Post('reset-password')
  @ApiOperation({ summary: 'Set a new password with the code that was sent to the account' })
  @ApiResponse({ status: 200, description: 'Password reset successful' })
  @ApiResponse({ status: 400, description: 'Invalid or expired reset code' })
  @ApiResponse({ status: 429, description: 'Too many requests (per-IP rate limit)' })
  @HttpCode(200)
  async resetPassword(@Body() body: ResetPasswordDto) {
    const identifier = resolvePasswordResetIdentifier(body);
    return identifier.channel === 'sms'
      ? this.authService.resetPasswordByPhone(identifier.value, body.code, body.newPassword)
      : this.authService.resetPassword(identifier.value, body.code, body.newPassword);
  }

  @Public()
  @Get('verify-email')
  @ApiOperation({ summary: 'Verify email address' })
  @ApiResponse({ status: 200, description: 'Email verified successfully' })
  @ApiResponse({ status: 400, description: 'Invalid or expired token' })
  async verifyEmail(@Query() query: VerifyEmailDto) {
    return this.authService.verifyEmail(query.token);
  }

  @Public()
  @Post('resend-verification')
  @ApiOperation({ summary: 'Resend verification email' })
  @ApiResponse({ status: 200, description: 'Verification email sent if account exists' })
  @HttpCode(200)
  async resendVerification(@Body() body: ResendVerificationDto) {
    return this.authService.resendVerificationEmail(body.email);
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Get('me')
  @ApiOperation({ summary: 'Get current user profile' })
  @ApiResponse({ status: 200, description: 'Current user data' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  async getCurrentUser(@CurrentUser() user: JwtSessionUser) {
    return user;
  }

  private getClientIp(req: ExRequest): string {
    return (
      (req.headers['x-forwarded-for'] as string)?.split(',')[0].trim() ||
      (req.socket?.remoteAddress as string) ||
      'unknown'
    );
  }
}
