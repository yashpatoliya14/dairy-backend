import { describe, expect, it } from 'vitest';
import {
  describePayment,
  paymentStatus,
  planStats,
  summarizeDairies,
  summarizeRevenue,
  type PaymentRow,
} from './admin-billing.js';

const now = new Date('2027-03-15T10:00:00Z');
const row = (o: Partial<PaymentRow>): PaymentRow => ({
  orderId: 'o',
  amount: 19900,
  selection: { tier: 'standard', periodMonths: 1, customers: null },
  status: 'paid',
  createdAt: new Date('2027-03-01T10:00:00Z'),
  paidAt: new Date('2027-03-01T10:01:00Z'),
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
        { status: 'created', createdAt: new Date('2027-03-15T09:50:00Z') },
        now,
      ),
    ).toBe('pending');
    expect(
      paymentStatus(
        { status: 'created', createdAt: new Date('2027-03-15T09:00:00Z') },
        now,
      ),
    ).toBe('failed');
    expect(
      describePayment(
        row({
          status: 'created',
          paidAt: null,
          createdAt: new Date('2027-03-15T09:00:00Z'),
        }),
        now,
      ).renewsAt,
    ).toBeNull();
  });
});

describe('admin revenue', () => {
  it('counts only paid orders and splits plans, extra messages, monthly and yearly', () => {
    const r = summarizeRevenue([
      row({}),
      row({
        amount: 214900,
        selection: { tier: 'standard', periodMonths: 12 },
        paidAt: new Date('2027-02-10T10:00:00Z'),
      }),
      row({ amount: 12500, selection: { topup: 500 } }),
      row({ status: 'created', paidAt: null }),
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

  it('summarizes dairies: paying, trial, expired, expiring this week, messages sent this month and WhatsApp cost', () => {
    const old = new Date('2026-01-01');
    const s = summarizeDairies(
      [
        {
          createdAt: old,
          planTier: 'standard',
          planStartedAt: '2027-03-01T00:00:00Z',
          messagesUsed: 400, // since the purchase: not what this month cost
          sentMonth: '2027-03',
          sentMonthCount: 40,
        },
        {
          createdAt: old,
          planTier: 'starter',
          planStartedAt: '2027-02-18T00:00:00Z',
          messagesUsed: 10,
          sentMonth: '2027-03',
          sentMonthCount: 10,
        },
        {
          createdAt: old,
          planTier: 'starter',
          planStartedAt: '2026-01-18T00:00:00Z',
          messagesUsed: 99,
          sentMonth: '2027-02', // last month: not counted
          sentMonthCount: 99,
        },
        { createdAt: new Date('2027-03-10') },
        { createdAt: old },
      ],
      now,
    );
    expect(s).toMatchObject({
      dairies: 5,
      paying: 2,
      trial: 1,
      expired: 2,
      expiringSoon: 1,
      messagesThisMonth: 50,
      whatsappCostThisMonth: 7.5,
    });
  });
});

describe('plans page stats', () => {
  it('labels a purchase with the terms it was sold with (renamed plan, other size)', () => {
    const terms = {
      name: 'Basic',
      customers: 120,
      messages: 150,
      listPrice: 129,
      periodPrice: 129,
    };
    const d = describePayment(
      row({
        amount: 12900,
        selection: { tier: 'starter', periodMonths: 1, customers: null, terms },
      }),
      now,
    );
    expect(d).toMatchObject({
      tier: 'starter',
      customers: 120,
      label: 'Basic · Monthly · 120 customers',
    });
  });

  it('counts dairies per plan (monthly / yearly / lapsed), trials, and revenue per plan and for extra messages', () => {
    const active = (tier: string, months: number) => ({
      createdAt: '2026-01-01',
      planTier: tier,
      planCustomers: tier === 'custom' ? 300 : undefined,
      planPeriodMonths: months,
      planStartedAt: '2027-03-10T00:00:00Z',
    });
    const dairies = [
      active('starter', 1),
      active('starter', 12),
      active('custom', 1),
      {
        createdAt: '2026-01-01',
        planTier: 'standard',
        planStartedAt: '2026-12-01T00:00:00Z',
      }, // lapsed
      { createdAt: '2027-03-10' }, // trial
    ];
    const rows = [
      row({ amount: 9900, selection: { tier: 'starter', periodMonths: 1 } }),
      row({
        amount: 106900,
        selection: { tier: 'starter', periodMonths: 12 },
        paidAt: new Date('2027-02-01T10:00:00Z'),
      }),
      row({ amount: 12500, selection: { topup: 500 } }),
      row({
        amount: 2500,
        selection: { topup: 100 },
        paidAt: new Date('2027-01-05T10:00:00Z'),
      }),
      row({ amount: 19900, status: 'created', paidAt: null }), // not paid: not counted
    ];
    const s = planStats(dairies, rows, now);
    expect(s.tiers.starter).toMatchObject({
      active: 2,
      monthly: 1,
      yearly: 1,
      purchases: 2,
      revenue: 1168,
      revenueThisMonth: 99,
    });
    expect(s.tiers.standard).toMatchObject({
      active: 0,
      lapsed: 1,
      purchases: 0,
      revenue: 0,
    });
    expect(s.tiers.custom).toMatchObject({ active: 1 });
    expect(s.trial).toBe(1);
    expect(s.topup).toMatchObject({
      purchases: 2,
      messages: 600,
      revenue: 150,
      purchasesThisMonth: 1,
      messagesThisMonth: 500,
      revenueThisMonth: 125,
    });
  });
});
