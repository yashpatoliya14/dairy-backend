import {
  type CanActivate,
  type ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
  SetMetadata,
  UseGuards,
  applyDecorators,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request, Response } from 'express';

/** At most `limit` requests per `windowMs`, counted per client IP, logged-in user, or email/phone in the body. */
export interface RateRule {
  limit: number;
  windowMs: number;
  by: 'ip' | 'user' | 'email';
}

const RULES = 'rate-limit:rules';
const MIN = 60_000;

/** Sliding-window counter kept in memory (one server process per environment). */
export class RateLimiter {
  private readonly hits = new Map<string, number[]>();

  /** Records a hit; returns 0 when allowed, else the milliseconds until the next one is allowed. */
  hit(
    key: string,
    rule: Pick<RateRule, 'limit' | 'windowMs'>,
    now = Date.now(),
  ): number {
    const since = now - rule.windowMs;
    const list = (this.hits.get(key) ?? []).filter((t) => t > since);
    if (list.length >= rule.limit) {
      this.hits.set(key, list);
      return list[0] + rule.windowMs - now;
    }
    list.push(now);
    this.hits.set(key, list);
    if (this.hits.size > 20_000) this.sweep(now);
    return 0;
  }

  /** Drops expired counters so memory stays small. */
  private sweep(now: number) {
    // Drop keys idle for over an hour (no window here is longer).
    for (const [k, v] of this.hits)
      if (!v.length || v[v.length - 1] < now - 60 * MIN) this.hits.delete(k);
  }

  /** Clears all counters (used by tests). */
  reset() {
    this.hits.clear();
  }
}

/** The client's IP: the first X-Forwarded-For hop (set by the tunnel in front of the server), else the socket. */
export function clientIp(req: Request): string {
  const fwd = req.headers['x-forwarded-for'];
  const first = (Array.isArray(fwd) ? fwd[0] : fwd)?.split(',')[0]?.trim();
  return first || req.ip || req.socket?.remoteAddress || 'unknown';
}

/** Key to count requests by: client IP or signed-in user. */
function identity(
  req: Request & { user?: { sub?: string } },
  by: RateRule['by'],
): string | null {
  if (by === 'ip') return clientIp(req);
  if (by === 'user') return req.user?.sub ?? null;
  const body = (req.body ?? {}) as Record<string, unknown>;
  const id = body.email ?? body.phoneNumber ?? body.identifier;
  return typeof id === 'string' && id.trim() ? id.trim().toLowerCase() : null;
}

/** Rejects requests over the route's @RateLimit rules with 429. */
@Injectable()
export class RateLimitGuard implements CanActivate {
  static readonly limiter = new RateLimiter();

  constructor(private readonly reflector: Reflector) {}

  /** Counts the request against each rule; throws 429 when over. */
  canActivate(context: ExecutionContext): boolean {
    const rules =
      this.reflector.get<RateRule[]>(RULES, context.getHandler()) ?? [];
    const req = context.switchToHttp().getRequest<Request>();
    const route = `${context.getClass().name}.${context.getHandler().name}`;
    for (const rule of rules) {
      const id = identity(req, rule.by);
      if (!id) continue;
      const wait = RateLimitGuard.limiter.hit(
        `${route}:${rule.by}:${id}`,
        rule,
      );
      if (wait > 0) {
        const seconds = Math.ceil(wait / 1000);
        context
          .switchToHttp()
          .getResponse<Response>()
          .setHeader?.('Retry-After', String(seconds));
        const when =
          seconds < 90
            ? `${seconds} seconds`
            : `${Math.ceil(seconds / 60)} minutes`;
        throw new HttpException(
          `Too many attempts. Please try again in ${when}.`,
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
    }
    return true;
  }
}

/** Limits a route; put it after the auth guard so `by: 'user'` sees the caller. */
export const RateLimit = (...rules: RateRule[]) =>
  applyDecorators(SetMetadata(RULES, rules), UseGuards(RateLimitGuard));

export const Limits = {
  /** Password login: brute force per account, and per IP across accounts. */
  login: [
    { by: 'email', limit: 10, windowMs: 15 * MIN },
    { by: 'ip', limit: 60, windowMs: 15 * MIN },
  ],
  /** Codes are 6 digits and the code is also cleared after repeated failures (AuthService.otpFailed). */
  code: [
    { by: 'email', limit: 10, windowMs: 15 * MIN },
    { by: 'ip', limit: 60, windowMs: 15 * MIN },
  ],
  /** Sends an email: limits cost and mail-bombing someone's inbox. */
  email: [
    { by: 'email', limit: 5, windowMs: 60 * MIN },
    { by: 'ip', limit: 30, windowMs: 60 * MIN },
  ],
  /** Google sign-in: Google checks the token, so only cap requests per IP. */
  google: [{ by: 'ip', limit: 60, windowMs: 15 * MIN }],
  signup: [
    { by: 'email', limit: 5, windowMs: 60 * MIN },
    { by: 'ip', limit: 20, windowMs: 60 * MIN },
  ],
  /** WhatsApp sends are also metered by the plan quota; this stops runaway loops. */
  whatsapp: [{ by: 'user', limit: 300, windowMs: MIN }],
  /** Card scanning calls a paid vision model. */
  scan: [{ by: 'user', limit: 30, windowMs: 60 * MIN }],
} satisfies Record<string, RateRule[]>;
