import { createHmac } from 'node:crypto';
import { GUARDS_METADATA } from '@nestjs/common/constants.js';
import { HttpException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  RateLimitGuard,
  RateLimiter,
  clientIp,
  Limits,
} from '../guards/rate-limit.guard.js';
import { maskEmail, maskPhone, redactForLog } from './redact.js';
import { RequestLoggingMiddleware } from './request-logging.middleware.js';
import { WhatsAppController } from '../whatsapp/whatsapp.controller.js';
import { WhatsAppService } from '../whatsapp/whatsapp.service.js';
import { AuthController } from '../auth/auth.controller.js';
import { AdminAuthGuard } from '../guards/admin-auth.guard.js';
import { MailService } from '../auth/mail.service.js';

describe('rate limiter', () => {
  it('allows `limit` hits per window, then tells how long to wait', () => {
    const l = new RateLimiter();
    const rule = { limit: 3, windowMs: 60_000 };
    expect([0, 1, 2].map((i) => l.hit('k', rule, 1000 + i))).toEqual([0, 0, 0]);
    expect(l.hit('k', rule, 2000)).toBe(59_000);
    expect(l.hit('other', rule, 2000)).toBe(0);
    expect(l.hit('k', rule, 61_001)).toBe(0); // first hit slid out of the window
  });

  it('login: the 11th attempt on one account within 15 minutes gets 429', () => {
    RateLimitGuard.limiter.reset();
    const guard = new RateLimitGuard(new Reflector());
    const headers: Record<string, string> = {};
    const ctx = (email: string, ip = '1.2.3.4') =>
      ({
        getHandler: () => AuthController.prototype.login,
        getClass: () => AuthController,
        switchToHttp: () => ({
          getRequest: () => ({
            body: { email },
            headers: { 'x-forwarded-for': `${ip}, 10.0.0.1` },
            socket: {},
          }),
          getResponse: () => ({
            setHeader: (k: string, v: string) => (headers[k] = v),
          }),
        }),
      }) as any;
    for (let i = 0; i < 10; i++)
      expect(guard.canActivate(ctx('Ramesh@Test.com'))).toBe(true);
    let err: unknown;
    try {
      guard.canActivate(ctx('ramesh@test.com'));
    } catch (e) {
      err = e;
    }
    expect((err as HttpException).getStatus()).toBe(429);
    expect(Number(headers['Retry-After'])).toBeGreaterThan(0);
    // Another account from the same IP is still allowed.
    expect(guard.canActivate(ctx('other@test.com'))).toBe(true);
  });

  it('every auth entry point and WhatsApp send is limited', () => {
    const reflector = new Reflector();
    const rules = (c: any, m: string) =>
      reflector.get('rate-limit:rules', c.prototype[m]);
    for (const m of [
      'login',
      'adminLogin',
      'signup',
      'verifyEmail',
      'resendVerification',
      'forgotPassword',
      'resetPassword',
    ]) {
      expect({ m, limited: !!rules(AuthController, m)?.length }).toEqual({
        m,
        limited: true,
      });
    }
    for (const m of ['sendText', 'sendBill', 'sendTemplate', 'sendBulk']) {
      expect(rules(WhatsAppController, m)).toEqual(Limits.whatsapp);
    }
  });

  it('client IP is the first forwarded hop', () => {
    expect(
      clientIp({
        headers: { 'x-forwarded-for': '49.36.1.2, 172.16.0.1' },
      } as any),
    ).toBe('49.36.1.2');
    expect(clientIp({ headers: {}, ip: '127.0.0.1' } as any)).toBe('127.0.0.1');
  });
});

describe('logs carry no secrets or full phone numbers', () => {
  it('redacts codes, passwords, signatures and images; masks phones', () => {
    const out = redactForLog({
      email: 'a@b.com',
      code: '123456',
      newPassword: 'x',
      razorpay_signature: 'abc',
      phoneNumber: '9876543210',
      to: '+91 98765 43210',
      image: 'data:image/png;base64,' + 'A'.repeat(5000),
      customers: [{ name: 'Ram', phone: '9123456789' }],
      note: 'call 9876543210 tomorrow',
    }) as any;
    expect(out.code).toBe('[REDACTED]');
    expect(out.newPassword).toBe('[REDACTED]');
    expect(out.razorpay_signature).toBe('[REDACTED]');
    expect(out.image).toBe('[REDACTED]');
    expect(out.phoneNumber).toBe('******3210');
    expect(out.to).toBe('******3210');
    expect(out.customers[0].phone).toBe('******6789');
    expect(out.note).toBe('call ******3210 tomorrow');
    expect(JSON.stringify(out)).not.toContain('9876543210');
  });

  it('cuts long strings and big arrays', () => {
    const out = redactForLog({
      text: 'x'.repeat(1000),
      list: Array.from({ length: 50 }, (_, i) => i),
    }) as any;
    expect(out.text).toMatch(/…\(1000 chars\)$/);
    expect(out.list).toHaveLength(21);
  });

  it('request log line hides the OTP and the phone in the URL', () => {
    const lines: string[] = [];
    const mw = new RequestLoggingMiddleware();
    (mw as any).logger = { log: (m: string) => lines.push(m) };
    mw.use(
      {
        method: 'POST',
        originalUrl: '/auth/reset-password',
        query: {},
        body: { email: 'a@b.com', code: '654321', newPassword: 'p' },
      } as any,
      { on: () => undefined } as any,
      () => undefined,
    );
    mw.use(
      {
        method: 'GET',
        originalUrl: '/customers?search=9876543210',
        query: { search: '9876543210' },
        body: {},
      } as any,
      { on: () => undefined } as any,
      () => undefined,
    );
    expect(lines.join('\n')).not.toMatch(/654321|9876543210/);
  });

  it('the finish line names the caller (access log)', () => {
    const lines: string[] = [];
    const mw = new RequestLoggingMiddleware();
    (mw as any).logger = { log: (m: string) => lines.push(m) };
    let finish = () => undefined as void;
    const req: any = {
      method: 'GET',
      originalUrl: '/distributors/customers',
      query: {},
      body: {},
    };
    mw.use(
      req,
      {
        statusCode: 200,
        on: (_: string, f: () => void) => (finish = f),
      } as any,
      () => undefined,
    );
    req.user = { sub: 'admin-uid', role: 'admin' };
    finish();
    expect(lines[1]).toContain(
      'GET /distributors/customers 200 by admin:admin-uid',
    );
  });

  it('masks emails', () => {
    expect(maskEmail('ramesh.patel@gmail.com')).toBe('ra***@gmail.com');
    expect(maskPhone('id 12345')).toBe('id 12345');
  });

  it('the email code is logged only on the test server', async () => {
    for (const [env, shows] of [
      ['development', true],
      ['production', false],
      [undefined, false],
    ] as const) {
      const lines: string[] = [];
      const mail = new MailService({
        get: (k: string) => (k === 'APP_ENV' ? env : undefined),
      } as any);
      (mail as any).logger = {
        log: (m: string) => lines.push(m),
        warn: () => undefined,
        error: () => undefined,
      };
      await mail
        .sendCode('ramesh@test.com', '482913', 'reset')
        .catch(() => undefined);
      expect({ env, shows: lines.join('\n').includes('482913') }).toEqual({
        env,
        shows,
      });
      expect(lines.join('\n')).not.toContain('ramesh@test.com');
    }
  });
});

describe('WhatsApp', () => {
  const svc = (secret?: string) =>
    new (WhatsAppService as any)({
      get: (k: string) => (k === 'WHATSAPP_APP_SECRET' ? secret : undefined),
    }) as WhatsAppService;

  it('webhook signature must match the app secret', () => {
    const body = Buffer.from('{"object":"whatsapp_business_account"}');
    const good =
      'sha256=' + createHmac('sha256', 's3cret').update(body).digest('hex');
    const s = svc('s3cret');
    expect(s.webhookSignatureOk(body, good)).toBe(true);
    expect(s.webhookSignatureOk(body, 'sha256=' + '0'.repeat(64))).toBe(false);
    expect(s.webhookSignatureOk(body, undefined)).toBe(false);
    expect(s.webhookSignatureOk(Buffer.from('{"tampered":1}'), good)).toBe(
      false,
    );
  });

  it('debug, inspect, templates and template creation are admin only', () => {
    for (const m of [
      'getDebug',
      'inspectNode',
      'listTemplates',
      'createBillTemplate',
    ]) {
      const guards = Reflect.getMetadata(
        GUARDS_METADATA,
        (WhatsAppController.prototype as any)[m],
      );
      expect({ m, guards }).toEqual({ m, guards: [AdminAuthGuard] });
    }
  });
});
