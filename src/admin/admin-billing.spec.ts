import { describe, expect, it } from 'vitest';
import {
  describePayment,
  paymentStatus,
  summarizeDairies,
  summarizeRevenue,
  type PaymentRow,
} from './admin-billing.js';

const now = new Date('2027-03-15T10:00:00Z');
const row = (o: Partial<PaymentRow>): PaymentRow => ({
  order_id: 'o',
  did: 'd1',
  amount: 19900,
  selection: { tier: 'standard', periodMonths: 1, customers: null },
  status: 'paid',
  created_at: '2027-03-01T10:00:00Z',
  paid_at: '2027-03-01T10:01:00Z',
  ...o,
});

describe('payment history', () => {
  it('describes a plan purchase with its renewal date and amount in rupees', () => {
    const d = describePayment(row({}), now);
    expect(d).toMatchObject({
      type: 'plan',
      tier: 'standard',
      amount: 199,
      customers: 200,
      status: 'paid',
    });
    expect(d.label).toBe('Standard · Monthly · 200 customers');
    expect(d.renewsAt?.slice(0, 10)).toBe('2027-04-01');
  });

  it('describes extra messages', () => {
    const d = describePayment(
      row({ amount: 12500, selection: { topup: 500 } }),
      now,
    );
    expect(d).toMatchObject({
      type: 'topup',
      messages: 500,
      amount: 125,
      renewsAt: null,
    });
  });

  it('unpaid orders are pending for 30 minutes, then failed', () => {
    expect(
      paymentStatus(
        { status: 'created', created_at: '2027-03-15T09:50:00Z' },
        now,
      ),
    ).toBe('pending');
    expect(
      paymentStatus(
        { status: 'created', created_at: '2027-03-15T09:00:00Z' },
        now,
      ),
    ).toBe('failed');
    expect(
      describePayment(
        row({
          status: 'created',
          paid_at: null,
          created_at: '2027-03-15T09:00:00Z',
        }),
        now,
      ).renewsAt,
    ).toBeNull();
  });

  it('reads selection stored as JSON text', () => {
    expect(
      describePayment(
        row({
          selection: JSON.stringify({
            tier: 'custom',
            periodMonths: 12,
            customers: 400,
          }),
        }),
        now,
      ),
    ).toMatchObject({ tier: 'custom', customers: 400, periodMonths: 12 });
  });
});

describe('admin revenue', () => {
  it('counts only paid orders and splits plans, extra messages, monthly and yearly', () => {
    const r = summarizeRevenue([
      row({}),
      row({
        amount: 214900,
        selection: { tier: 'standard', periodMonths: 12 },
        paid_at: '2027-02-10T10:00:00Z',
      }),
      row({ amount: 12500, selection: { topup: 500 } }),
      row({ status: 'created', paid_at: null }),
    ]);
    expect(r).toMatchObject({
      total: 2473,
      plans: 2348,
      topups: 125,
      monthlyPlans: 199,
      yearlyPlans: 2149,
      payments: 3,
    });
    expect(r.byMonth).toEqual([
      { month: '2027-02', amount: 2149 },
      { month: '2027-03', amount: 324 },
    ]);
  });

  it('summarizes dairies: paying, trial, expired, expiring this week, messages and WhatsApp cost', () => {
    const old = new Date('2026-01-01');
    const s = summarizeDairies(
      [
        {
          createdAt: old,
          planTier: 'standard',
          planStartedAt: '2027-03-01T00:00:00Z',
          messagesUsed: 40,
        },
        {
          createdAt: old,
          planTier: 'starter',
          planStartedAt: '2027-02-18T00:00:00Z',
          messagesUsed: 10,
        },
        { createdAt: new Date('2027-03-10') },
        { createdAt: old },
      ],
      now,
    );
    expect(s).toMatchObject({
      dairies: 4,
      paying: 2,
      trial: 1,
      expired: 1,
      expiringSoon: 1,
      messagesThisMonth: 50,
      whatsappCostThisMonth: 7.5,
    });
  });
});
