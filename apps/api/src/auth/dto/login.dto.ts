import { IsBoolean, IsEmail, IsOptional, IsString, MinLength } from 'class-validator';

export class LoginDto {
  @IsEmail()
  email!: string;

  @IsString()
  @MinLength(8)
  password!: string;

  /**
   * "Keep me signed in on this device".
   *
   * Declared here so the contract is complete and Swagger states it; the login route is
   * authenticated by PASSPORT before any pipe runs, so the controller reads this field from the
   * request body with `resolveRememberMeFlag` rather than through this DTO.
   */
  @IsOptional()
  @IsBoolean()
  rememberMe?: boolean;

  /**
   * The one-time visual challenge the login gate answers BEFORE the password check. Declared so
   * the contract is complete and Swagger states it; like `rememberMe`, it is read from the body
   * by `LocalAuthGuard`/`CaptchaService` rather than through this DTO, because passport
   * authenticates the route before any pipe runs.
   */
  @IsString()
  @MinLength(8)
  captchaChallengeId!: string;

  @IsString()
  @MinLength(1)
  captchaAnswer!: string;
}
