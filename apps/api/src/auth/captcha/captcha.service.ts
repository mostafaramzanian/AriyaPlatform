import { Inject, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { createHmac, randomInt, randomUUID } from 'crypto';
import type { Redis } from 'ioredis';
import { REDIS_CLIENT } from '../../common/redis.module';
import { renderChallengeDataUrl } from './challenge-image';

/**
 * SERVER-VERIFIED LOGIN CAPTCHA.
 *
 * WHY IT LIVES HERE AND NOT IN THE BROWSER. A visual challenge that ships its own answer — as
 * JSON, a canvas the DOM exposes, or a cookie — can be read by the very automation it exists to
 * stop, so this service is the only place the answer ever exists outside a human's eyes: the API
 * returns the challenge id and the rendered image, and Redis holds a keyed HMAC of the answer
 * (never the plaintext).
 *
 * LIFECYCLE. A challenge is one `SET key value EX ttl` write: `captcha:{id}` →
 * `{ h: <hmac of the normalized answer>, a: <attempts left> }`. Verification runs inside ONE Lua
 * script so two concurrent login requests cannot both consume the same challenge: the first call
 * that arrives sees the record, every later call sees `GONE`. A correct answer deletes the record
 * outright (single-use, even when the password that follows is wrong); a wrong answer spends one
 * of MAX_ATTEMPTS and deletes the record when the budget is spent.
 *
 * FAIL-CLOSED. If Redis is unreachable the challenge can neither be created nor verified — the
 * caller gets a 503, never a silent bypass, which is the same contract the rate limiter keeps.
 *
 * ALPHABET. O/0 and I/1 are removed so a person never has to guess which glyph a pixel was
 * meant to be; what remains still leaves 32^6 ≈ 10^9 answers per challenge.
 */
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 6;
export const CAPTCHA_TTL_SECONDS = 150;
const CAPTCHA_MAX_ATTEMPTS = 3;
const KEY_PREFIX = 'captcha:';

export type CaptchaVerifyOutcome = 'OK' | 'WRONG' | 'GONE' | 'UNAVAILABLE';

/**
 * One call, one outcome: read the record, compare the HMAC, and retire or decrement it atomically.
 * Any response besides 'OK' can never fall through to password verification — the guard that
 * calls this throws before passport runs.
 */
const CONSUME_LUA = `
local raw = redis.call('GET', KEYS[1])
if not raw then return 'GONE' end
local obj = cjson.decode(raw)
if obj.h == ARGV[1] then
  redis.call('DEL', KEYS[1])
  return 'OK'
end
local attempts = tonumber(obj.a) or 1
if attempts <= 1 then
  redis.call('DEL', KEYS[1])
  return 'WRONG'
end
obj.a = attempts - 1
local ttl = redis.call('PTTL', KEYS[1])
if ttl > 0 then
  redis.call('SET', KEYS[1], cjson.encode(obj), 'PX', ttl)
else
  redis.call('DEL', KEYS[1])
end
return 'WRONG'
`;

/*
 * HOW THE CHALLENGE IS RENDERED — AND WHY IT IS NO LONGER AN SVG.
 *
 * This file used to build a small obsidian SVG with one <text> element per character of the answer,
 * which the login form injected with `dangerouslySetInnerHTML`. The answer was therefore IN THE
 * DOCUMENT: `document.querySelector('svg').textContent` — or a plain `curl` of
 * `POST /api/v1/auth/captcha/challenge` — returned it without anyone looking at a pixel. Every other
 * part of this service already treated the answer as a secret (only a keyed HMAC is stored, the record
 * is single-use, the store is Redis), so the image was the one place it leaked.
 *
 * The drawing now happens in `./challenge-image`: a 5x7 bitmap font rendered into an RGB canvas and
 * encoded as a PNG, server-side. What the browser receives is pixels — there is no textual form of the
 * answer anywhere in the response. That is a raster, not an obfuscated SVG: the difference is that
 * there is nothing left to decode.
 */

@Injectable()
export class CaptchaService {
  private readonly secret: string;

  constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis) {
    /*
     * The verifier key is server-side configuration: an explicit `CAPTCHA_HMAC_SECRET` when the
     * operator publishes one, otherwise the deployment's existing JWT secret material — the same
     * convention the rest of auth already relies on. It is never sent to a client and never
     * logged.
     */
    this.secret =
      process.env.CAPTCHA_HMAC_SECRET || process.env.JWT_SECRET || 'aria-captcha-development-key';
  }

  private mac(normalizedAnswer: string): string {
    return createHmac('sha256', this.secret).update(normalizedAnswer).digest('hex');
  }

  async createChallenge(): Promise<{
    challengeId: string;
    image: string;
    expiresInSeconds: number;
  }> {
    const answer = Array.from(
      { length: CODE_LENGTH },
      () => ALPHABET[randomInt(ALPHABET.length)]
    ).join('');
    const challengeId = randomUUID();
    const record = JSON.stringify({ h: this.mac(answer), a: CAPTCHA_MAX_ATTEMPTS });
    try {
      await this.redis.set(`${KEY_PREFIX}${challengeId}`, record, 'EX', CAPTCHA_TTL_SECONDS);
    } catch {
      throw new ServiceUnavailableException('کد امنیتی در حال حاضر قابل صدور نیست.');
    }
    return {
      challengeId,
      image: renderChallengeDataUrl(answer),
      expiresInSeconds: CAPTCHA_TTL_SECONDS,
    };
  }

  /**
   * Verifies AND retires a challenge in one atomic step. `answer` is normalized the same way it
   * was keyed — uppercase, trimmed — so case in the input box is not a trap for the person.
   */
  async verify(challengeId: unknown, answer: unknown): Promise<CaptchaVerifyOutcome> {
    if (typeof challengeId !== 'string' || challengeId.length < 8 || challengeId.length > 64) {
      return 'GONE';
    }
    const normalized = typeof answer === 'string' ? answer.trim().toUpperCase() : '';
    if (normalized.length === 0 || normalized.length > 12) {
      return 'WRONG';
    }
    try {
      const result = await this.redis.eval(
        CONSUME_LUA,
        1,
        `${KEY_PREFIX}${challengeId}`,
        this.mac(normalized)
      );
      return result === 'OK' ? 'OK' : result === 'GONE' ? 'GONE' : 'WRONG';
    } catch {
      return 'UNAVAILABLE';
    }
  }
}
