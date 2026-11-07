import { Injectable, Inject, NestMiddleware, Logger } from '@nestjs/common';
import { Request, Response, NextFunction } from 'express';
import type { Redis } from 'ioredis';
import { REDIS_CLIENT } from './redis.module';

/**
 * Phase 49S-1: distributed Redis-backed rate limiter for security-sensitive
 * public auth endpoints. Replaces the previous in-memory, login-only limiter so
 * that rate limits survive process restarts and work across multiple API
 * instances behind a load balancer.
 *
 * Covered endpoints:
 * - POST /auth/login      (count failed 401 responses, keyed by email then IP)
 * - POST /auth/register   (count requests, keyed by IP)
 * - POST /auth/refresh    (count requests, keyed by IP)
 * - POST /auth/forgot-password (count requests, keyed by IP)
 * - POST /auth/reset-password  (count requests, keyed by IP)
 * - GET  /auth/verify-email    (count requests, keyed by IP)
 * - POST /auth/resend-verification (count requests, keyed by IP)
 * - POST /public/leads    (PHASE 8.1: count requests, keyed by IP; the public marketing
 *                          site's only unauthenticated write)
 * - POST /public/pricing/estimate (PHASE 8.2: count requests, keyed by IP; a read of the
 *                          published price list, with its own, larger budget)
 *
 * No global rate limit is applied to ordinary authenticated routes in this phase.
 */
@Injectable()
export class RateLimitMiddleware implements NestMiddleware {
  private readonly logger = new Logger(RateLimitMiddleware.name);
  private readonly maxAttempts: number;
  private readonly windowSeconds: number;
  private readonly trustedProxy?: string;

  constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis) {
    this.maxAttempts = Number(process.env.RATE_LIMIT_MAX_ATTEMPTS || '5');
    this.windowSeconds = Number(process.env.RATE_LIMIT_WINDOW_SECONDS || '900'); // 15 min
    this.trustedProxy = process.env.TRUSTED_PROXY_CIDR;
  }

  use(req: Request, res: Response, next: NextFunction) {
    const route = this.classifyRoute(req);
    if (!route) {
      return next();
    }

    // PHASE 8.1: a route may carry its OWN budget. Auth keeps the platform defaults
    // (`RATE_LIMIT_*`); the public lead form has a different job — it must absorb a shared
    // office IP without absorbing a flood — so it states its own numbers in `classifyRoute`
    // and this function honours them, falling back to the platform defaults when absent.
    const maxAttempts = route.maxAttempts ?? this.maxAttempts;
    const windowSeconds = route.windowSeconds ?? this.windowSeconds;

    const identifier = this.resolveIdentifier(req, route);
    const key = `rl:${route.action}:${identifier}`;

    this.redis
      .get(key)
      .then((value) => {
        const count = value ? Number(value) : 0;
        if (count >= maxAttempts) {
          return res.status(429).json({
            statusCode: 429,
            message: 'Too many requests. Please try again later.',
            error: 'TooManyRequests',
          });
        }

        if (route.countOn === 'request') {
          this.incrementKey(key, windowSeconds).catch((err) =>
            this.logger.warn({ err, key }, 'Rate limit increment failed'),
          );
          return next();
        }

        // countOn === 'failure': record after response finishes.
        res.on('finish', () => {
          if (res.statusCode === 401) {
            this.incrementKey(key, windowSeconds).catch((err) =>
              this.logger.warn({ err, key }, 'Rate limit increment failed'),
            );
          } else if (res.statusCode === 200) {
            this.redis.del(key).catch((err) =>
              this.logger.warn({ err, key }, 'Rate limit reset failed'),
            );
          }
        });
        return next();
      })
      .catch((err) => {
        this.logger.error({ err, key }, 'Rate limit check failed; denying request');
        return res.status(503).json({
          statusCode: 503,
          message: 'Service temporarily unavailable. Please try again later.',
          error: 'ServiceUnavailable',
        });
      });
  }

  private async incrementKey(key: string, windowSeconds: number): Promise<void> {
    const pipeline = this.redis.pipeline();
    pipeline.incr(key);
    pipeline.expire(key, windowSeconds, 'NX');
    await pipeline.exec();
  }

  private classifyRoute(req: Request): {
    action: string;
    countOn: 'request' | 'failure';
    maxAttempts?: number;
    windowSeconds?: number;
  } | null {
    // `originalUrl` is part of Express's own `Request` — no assertion needed;
    // the `url`/`path` fallbacks keep the pre-express shapes the unit tests pass.
    const original = req.originalUrl || req.url || req.path || '';
    const method = req.method?.toUpperCase() || '';

    // PHASE 8.1: the public lead form — the only unauthenticated WRITE in the platform.
    // It is counted on request (not on failure): there is no credential to fail, so the only
    // thing that distinguishes a flood from a customer is frequency. Measured per IP, which is
    // why the default budget is larger than auth's: a whole office can legitimately submit
    // from one address in an afternoon.
    if (method === 'POST' && original.includes('/public/leads')) {
      return {
        action: 'public-lead',
        countOn: 'request',
        maxAttempts: Number(process.env.PUBLIC_LEAD_RATE_LIMIT_MAX || '5'),
        windowSeconds: Number(process.env.PUBLIC_LEAD_RATE_LIMIT_WINDOW_SECONDS || '3600'),
      };
    }
    // PHASE 8.2: the public pricing estimate. Counted on request for the same reason the lead form
    // is — there is no credential to fail — and with a larger budget because comparing a few
    // configurations is a legitimate thing for a visitor to do. It is bounded at all because a
    // request writes one snapshot row, and an unbounded write path is an unbounded storage cost.
    if (method === 'POST' && original.includes('/public/pricing/estimate')) {
      return {
        action: 'public-pricing',
        countOn: 'request',
        maxAttempts: Number(process.env.PUBLIC_PRICING_RATE_LIMIT_MAX || '30'),
        windowSeconds: Number(process.env.PUBLIC_PRICING_RATE_LIMIT_WINDOW_SECONDS || '3600'),
      };
    }
    if (method === 'POST' && original.includes('/auth/login')) {
      return { action: 'login', countOn: 'failure' };
    }
    // The login CAPTCHA issuer: counted on request — there is no credential to fail — with its
    // own budget because a stuck person may legitimately refresh a few times, while an unbounded
    // generator is an unbounded render+Redis cost.
    if (method === 'POST' && original.includes('/auth/captcha/challenge')) {
      return {
        action: 'captcha-challenge',
        countOn: 'request',
        maxAttempts: Number(process.env.CAPTCHA_RATE_LIMIT_MAX || '40'),
        windowSeconds: Number(process.env.CAPTCHA_RATE_LIMIT_WINDOW_SECONDS || '900'),
      };
    }
    // PHASE 8.3: the public ROI calculator. Counted on request for the same reason its two
    // predecessors are, and with a budget of its own because its job is different again: it writes
    // NO row, so this limit bounds computation rather than storage. It is smaller than the pricing
    // budget, because a visitor compares prices for a while but does not recalculate a business case
    // twenty times an hour.
    if (method === 'POST' && original.includes('/public/roi/estimate')) {
      return {
        action: 'public-roi',
        countOn: 'request',
        maxAttempts: Number(process.env.PUBLIC_ROI_RATE_LIMIT_MAX || '20'),
        windowSeconds: Number(process.env.PUBLIC_ROI_RATE_LIMIT_WINDOW_SECONDS || '3600'),
      };
    }
    if (method === 'POST' && original.includes('/auth/register')) {
      return { action: 'register', countOn: 'request' };
    }
    if (method === 'POST' && original.includes('/auth/refresh')) {
      return { action: 'refresh', countOn: 'request' };
    }
    if (method === 'POST' && original.includes('/auth/forgot-password')) {
      return { action: 'forgot-password', countOn: 'request' };
    }
    if (method === 'POST' && original.includes('/auth/reset-password')) {
      return { action: 'reset-password', countOn: 'request' };
    }
    if (method === 'GET' && original.includes('/auth/verify-email')) {
      return { action: 'verify-email', countOn: 'request' };
    }
    if (method === 'POST' && original.includes('/auth/resend-verification')) {
      return { action: 'resend-verification', countOn: 'request' };
    }

    return null;
  }

  private resolveIdentifier(req: Request, route: { action: string }): string {
    const ip = this.getClientIp(req);
    if (route.action === 'login') {
      const email = (req.body?.email as string) || '';
      return email ? `email:${email}` : `ip:${ip}`;
    }
    return `ip:${ip}`;
  }

  private getClientIp(req: Request): string {
    // Only trust x-forwarded-for when a trusted proxy CIDR is configured.
    if (this.trustedProxy) {
      const forwarded = (req.headers['x-forwarded-for'] as string)?.split(',')[0].trim();
      if (forwarded) return forwarded;
    }
    return (req.socket?.remoteAddress as string) || 'unknown';
  }
}
