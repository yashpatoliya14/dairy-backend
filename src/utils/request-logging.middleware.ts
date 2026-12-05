import { Injectable, Logger, type NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { maskPhone, redactForLog } from './redact.js';

/** Logs each request with sensitive data masked.
 */
@Injectable()
export class RequestLoggingMiddleware implements NestMiddleware {
  private readonly logger = new Logger('HTTP');

  /** Logs each request when its response finishes.
   */
  use(request: Request, response: Response, next: NextFunction) {
    const startedAt = Date.now();
    const requestBody = this.sanitizeBody(request.body);
    const query = Object.keys(request.query).length
      ? ` query=${JSON.stringify(redactForLog(request.query))}`
      : '';
    const body = Object.keys(requestBody).length
      ? ` body=${JSON.stringify(requestBody)}`
      : '';

    this.logger.log(
      `Incoming ${request.method} ${maskPhone(request.originalUrl)}${query}${body}`,
    );

    response.on('finish', () => {
      // Who made the call (set by the auth guard): an access log, e.g. of admin views of phone numbers.
      const user = (
        request as Request & { user?: { sub?: string; role?: string } }
      ).user;
      const by = user?.sub ? `by ${user.role ?? 'user'}:${user.sub} ` : '';
      this.logger.log(
        `${request.method} ${maskPhone(request.originalUrl)} ${response.statusCode} ${by}` +
          `${Date.now() - startedAt}ms`,
      );
    });

    next();
  }

  /** Request body with sensitive fields masked.
   */
  private sanitizeBody(body: unknown): Record<string, unknown> {
    if (!body || typeof body !== 'object' || Array.isArray(body)) return {};
    return redactForLog(body) as Record<string, unknown>;
  }
}
