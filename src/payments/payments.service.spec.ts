import { createHmac } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PaymentsService } from './payments.service.js';

const sel = { tier: 'standard', periodMonths: 1, customers: null };
/** A 'created' plan_payments row for order_1. */
const order = (selection: object) => ({
  orderId: 'order_1',
  distributor: { did: 'd1' },
  selection,
  status: 'created',
});
const sign = (body: string, secret: string) =>
  createHmac('sha256', secret).update(body).digest('hex');

describe('PaymentsService', () => {
  let d: any; // the distributor's plan row
  let em: any;
  let paid: any; // the order the next webhook pays
  let service: PaymentsService;
  let env: Record<string, string | undefined>;

  beforeEach(() => {
    d = { createdAt: new Date('2026-01-01') };
    const dist = { did: 'd1', plan: d };
    paid = order(sel);
    em = {
      // The locked 'created' order matches once; once paid, no 'created' row is left.
      findOne: vi.fn().mockResolvedValueOnce(paid).mockResolvedValue(null),
      findOneOrFail: vi.fn().mockResolvedValue(dist),
      flush: vi.fn(),
      refresh: vi.fn(),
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
      {
        getEntityManager: () => em,
        count: vi.fn().mockResolvedValue(1),
      } as any,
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
    em.findOne = vi
      .fn()
      .mockResolvedValueOnce(order({ topup: 500 }))
      .mockResolvedValue(null);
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
    expect(paid).toMatchObject({ status: 'paid', paymentId: 'pay_1' });
    expect(paid.paidAt).toBeInstanceOf(Date);
    // Locked, so verify and the webhook arriving together cannot both apply it.
    expect(em.findOne.mock.calls[0][2]).toMatchObject({ lockMode: 3 });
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
