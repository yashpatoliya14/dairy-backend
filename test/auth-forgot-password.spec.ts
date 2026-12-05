import { describe, expect, it, vi } from 'vitest';
import { MailService } from '../src/auth/mail.service.js';
import { ConfigService } from '@nestjs/config';
import { AuthService } from '../src/auth/auth.service.js';

describe('MailService & Forgot Password', () => {
  it('instantiates correctly without SMTP configuration', () => {
    const config = new ConfigService({});
    const mailService = new MailService(config);
    expect(mailService.isConfigured()).toBe(false);
  });

  it('detects Resend API configuration', () => {
    const config = new ConfigService({
      RESEND_API_KEY: 're_test_key_123',
    });
    const mailService = new MailService(config);
    expect(mailService.isConfigured()).toBe(true);
  });

  it('detects Brevo API configuration', () => {
    const config = new ConfigService({
      BREVO_API_KEY: 'xkeysib-test_key_123',
    });
    const mailService = new MailService(config);
    expect(mailService.isConfigured()).toBe(true);
  });

  it('detects SMTP configuration', () => {
    const config = new ConfigService({
      SMTP_HOST: 'smtp.gmail.com',
      SMTP_PORT: '587',
      SMTP_USER: 'test@example.com',
      SMTP_PASSWORD: 'app-password',
    });
    const mailService = new MailService(config);
    expect(mailService.isConfigured()).toBe(true);
  });

  it('throws descriptive error if sendCode called with no provider configured', async () => {
    const config = new ConfigService({});
    const mailService = new MailService(config);
    await expect(
      mailService.sendCode('user@example.com', '123456', 'reset'),
    ).rejects.toThrow('Email service is not configured');
  });

  it('never returns the reset code and voids it after 5 wrong guesses', async () => {
    const user: Record<string, any> = {
      uid: 'u1',
      email: 'owner@example.com',
      passwordHash: 'x',
    };
    const users = {
      findOne: vi.fn(async () => user),
      getEntityManager: () => ({ flush: vi.fn(async () => undefined) }),
    };
    let sentCode = '';
    const mail = {
      sendCode: vi.fn(async (_e: string, code: string) => {
        sentCode = code;
      }),
    };
    const auth = new AuthService(
      users as any,
      {} as any,
      {} as any,
      mail as any,
    );

    const res = await auth.forgotPassword({
      email: 'owner@example.com',
    } as any);
    expect(res).not.toHaveProperty('devOtp');
    expect(JSON.stringify(res)).not.toContain(sentCode);

    const wrong = sentCode === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++) {
      await expect(
        auth.resetPassword({
          email: 'owner@example.com',
          code: wrong,
          newPassword: 'Secret#123',
        } as any),
      ).rejects.toThrow('Invalid or expired reset code');
    }
    // The real code no longer works: a brute-forcer gets 5 guesses per code, not a million.
    await expect(
      auth.resetPassword({
        email: 'owner@example.com',
        code: sentCode,
        newPassword: 'Secret#123',
      } as any),
    ).rejects.toThrow('Invalid or expired reset code');
  });
});
