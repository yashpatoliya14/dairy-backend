import { createHmac } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PaymentsService } from './payments.service.js';

const sel = { tier: 'standard', periodMonths: 1, customers: null };
const sign = (body: string, secret: string) =>
  createHmac('sha256', secret).update(body).digest('hex');

describe('PaymentsService', () => {
  let d: any; // the distributor's plan row
  let em: any;
  let service: PaymentsService;
  let env: Record<string, string | undefined>;

  beforeEach(() => {
    d = { createdAt: new Date('2026-01-01') };
    const dist = { did: 'd1', plan: d };
    em = {
      // First call: the UPDATE ... RETURNING; it only "matches" once, like status = 'created'.
      execute: vi
        .fn()
        .mockResolvedValueOnce([{ did: 'd1', selection: sel }])
        .mockResolvedValue([]),
      findOneOrFail: vi.fn().mockResolvedValue(dist),
      flush: vi.fn(),
      refresh: vi.fn(),
      getConnection: () => ({
        execute: vi.fn().mockResolvedValue([{ '?column?': 1 }]),
      }),
    };
    em.transactional = (cb: any) => cb(em);
    env = {
      RAZORPAY_KEY_ID: 'rzp_test',
      RAZORPAY_KEY_SECRET: 'ks',
      RAZORPAY_WEBHOOK_SECRET: 'wh',
    };
    service = new PaymentsService(
      {
        getEntityManager: () => em,
        findOne: vi.fn().mockResolvedValue(dist),
      } as any,
      { get: (k: string) => env[k] } as any,
    );
  });

  const webhook = (event = 'order.paid') => {
    const body = {
      event,
      payload: {
        order: { entity: { id: 'order_1' } },
        payment: { entity: { id: 'pay_1' } },
      },
    };
    const raw = JSON.stringify(body);
    return { raw: Buffer.from(raw), sig: sign(raw, 'wh'), body };
  };

  it('a paid top-up adds its messages to the balance, not a plan', async () => {
    em.execute = vi
      .fn()
      .mockResolvedValueOnce([{ did: 'd1', selection: { topup: 500 } }])
      .mockResolvedValue([]);
    const { raw, sig, body } = webhook();
    await service.handleWebhook(raw, sig, body);
    expect(d.messagesLeft).toBe(500);
    expect(d.planTier).toBeUndefined();
  });

  it('plan reset works only on the test server', async () => {
    d.planTier = 'standard';
    d.planStartedAt = new Date();
    await expect(service.resetForTesting('u1')).rejects.toThrow(
      /only available on the test server/,
    );
    expect(d.planTier).toBe('standard');
    env.APP_ENV = 'development';
    const res = await service.resetForTesting('u1');
    expect(d.planTier).toBeNull();
    expect(res.plan).toMatchObject({ status: 'trial', quota: 100 });
  });

  it('webhook order.paid applies the plan exactly once', async () => {
    const { raw, sig, body } = webhook();
    await service.handleWebhook(raw, sig, body);
    await service.handleWebhook(raw, sig, body); // Razorpay retry: no second apply
    expect(d).toMatchObject({
      planTier: 'standard',
      planCustomers: 200,
      messagesLeft: 200,
    });
    expect(em.flush).toHaveBeenCalledTimes(1);
  });

  it('webhook rejects a bad signature and fails loudly without a secret', async () => {
    const { raw, body } = webhook();
    await expect(service.handleWebhook(raw, 'bad', body)).rejects.toThrow(
      /signature/,
    );
    env.RAZORPAY_WEBHOOK_SECRET = undefined;
    await expect(
      service.handleWebhook(raw, sign(raw.toString(), 'wh'), body),
    ).rejects.toThrow(/not configured/);
    expect(d.planTier).toBeUndefined();
  });

  it('verify after the webhook already applied the plan still succeeds', async () => {
    const { raw, sig, body } = webhook();
    await service.handleWebhook(raw, sig, body);
    const res = await service.verifyPayment('u1', {
      razorpay_order_id: 'order_1',
      razorpay_payment_id: 'pay_1',
      razorpay_signature: sign('order_1|pay_1', 'ks'),
    });
    expect(res.plan).toMatchObject({ status: 'active', tier: 'standard' });
  });
});
