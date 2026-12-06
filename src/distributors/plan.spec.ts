import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CATALOG,
  istDayOf,
  planBlockReason,
  planPrice,
  planSummary,
  quotaMonthOf,
  termsFor,
  tierPrice,
  topupPrice,
  type PlanCatalog,
} from './plan.js';

/** The launch catalog with some changes. */
const edited = (f: (c: PlanCatalog) => void) => {
  const c = structuredClone(DEFAULT_CATALOG) as PlanCatalog;
  f(c);
  return c;
};

const now = new Date('2027-03-01T10:00:00Z');
const old = new Date('2026-01-01T00:00:00Z');

describe('plan', () => {
  it('Starter ₹99 / 100 customers / 100 messages; Standard ₹199 / 200 / 200', () => {
    expect(tierPrice('starter', 1)).toMatchObject({
      price: 99,
      quota: 100,
      whatsappCost: 15,
      periodPrice: 99,
    });
    expect(tierPrice('standard', 1)).toMatchObject({
      price: 199,
      quota: 200,
      whatsappCost: 30,
      periodPrice: 199,
    });
  });

  it('Custom is ₹1 a customer less ₹1 (300 -> ₹299), with 1 message per customer', () => {
    expect(planPrice(300)).toMatchObject({
      price: 299,
      quota: 300,
      periodPrice: 299,
    });
    expect(planPrice(400)).toMatchObject({ price: 399, quota: 400 });
    expect(planPrice(500)).toMatchObject({ price: 499, quota: 500 });
  });

  it('yearly takes 10% off; quota here is per month (the plan gives 12 of them up front)', () => {
    expect(tierPrice('starter', 12)).toMatchObject({
      periodPrice: 1069,
      quota: 100,
    }); // 1188 - 10%
    expect(tierPrice('standard', 12).periodPrice).toBe(2149); // 2388 - 10%
    const year = planPrice(300, 12);
    expect(year).toMatchObject({
      periodPrice: 3229,
      quota: 300,
      periodSavings: 359,
    }); // 299 x 12 - 10%
  });

  it('extra messages cost ₹0.25 each', () => {
    expect(topupPrice(100)).toBe(25);
    expect(topupPrice(1000)).toBe(250);
  });

  it('renewal date follows the period', () => {
    const p = planSummary(
      {
        createdAt: old,
        planTier: 'starter',
        planPeriodMonths: 12,
        planStartedAt: '2027-01-15T00:00:00Z',
      },
      now,
    );
    expect(p.renewsAt?.slice(0, 7)).toBe('2028-01');
    expect(p.periodLabel).toBe('Yearly');
  });

  it('trial is Starter for 30 days (100 customers, 100 messages of any kind), then expires', () => {
    const trial = planSummary(
      { createdAt: new Date('2027-02-10'), messagesLeft: 100 },
      now,
    );
    expect(trial.status).toBe('trial');
    expect(trial.quota).toBe(100);
    expect(trial.customers).toBe(100);
    expect(trial.features.daily).toBe(true);

    const expired = planSummary({ createdAt: old }, now);
    expect(expired.status).toBe('expired');
    expect(planBlockReason(expired, 'bill', 1)).toMatch(/trial has ended/);
  });

  it('any message kind is allowed; only the message balance limits sending', () => {
    const plan = planSummary(
      {
        createdAt: old,
        planTier: 'starter',
        messagesLeft: 1,
        messagesUsed: 99,
      },
      now,
    );
    expect(plan.features).toEqual({
      monthly: true,
      biweekly: true,
      weekly: true,
      daily: true,
      qr: true,
    });
    for (const kind of ['daily', 'weekly', 'biweekly', 'bill'] as const)
      expect(planBlockReason(plan, kind, 1)).toBeNull();
    expect(planBlockReason(plan, 'daily', 2)).toMatch(/1 left, 2 needed/);
  });

  it('quota is the balance plus what was used, and drops to nothing once the plan lapses', () => {
    expect(
      planSummary(
        {
          createdAt: old,
          planTier: 'standard',
          messagesLeft: 650,
          messagesUsed: 50,
        },
        now,
      ),
    ).toMatchObject({ quota: 700, used: 50, left: 650 });
    const lapsed = planSummary(
      {
        createdAt: old,
        planTier: 'standard',
        planStartedAt: '2027-01-01T00:00:00Z',
        messagesLeft: 650,
      },
      now,
    );
    expect(lapsed).toMatchObject({ status: 'expired', quota: 0, left: 0 });
    expect(planBlockReason(lapsed, 'bill', 1)).toMatch(/plan has ended/);
  });

  it('a restarted trial (test reset) runs 30 days from the reset', () => {
    const d = { createdAt: old, trialStartedAt: '2027-02-20T00:00:00Z' };
    expect(planSummary(d, now).status).toBe('trial');
    expect(planSummary(d, new Date('2027-03-23T00:00:00Z')).status).toBe(
      'expired',
    );
  });

  it('accounts older than launch get 30 days from launch', () => {
    const p = planSummary({ createdAt: old }, new Date('2026-12-20T00:00:00Z'));
    expect(p.status).toBe('trial');
  });

  it('ignores invalid customer counts', () => {
    expect(planSummary({ createdAt: old, planCustomers: 0 }, now).status).toBe(
      'expired',
    );
    expect(
      planSummary({ createdAt: old, planCustomers: 12.5 }, now).status,
    ).toBe('expired');
  });
});

describe('istDayOf', () => {
  it('rolls to the next day at midnight India time', () => {
    expect(istDayOf(new Date('2026-12-02T18:29:00Z'))).toBe('2026-12-02');
    expect(istDayOf(new Date('2026-12-02T18:30:00Z'))).toBe('2026-12-03');
  });
});

describe('plan with an edited catalog', () => {
  const now = new Date('2027-03-01T10:00:00Z');
  const old = new Date('2026-01-01T00:00:00Z');
  const cat = edited((c) => {
    c.plans.starter.price = 149;
    c.plans.starter.messages = 150;
    c.plans.custom.pricePerCustomer = 2;
    c.plans.custom.messagesPerCustomer = 2;
    c.yearly.discountPercent = 20;
    c.topup.pricePerMessage = 0.3;
    c.trial = { days: 14, customers: 50, messages: 60 };
  });

  it('prices, messages a month, yearly discount and extra messages follow the catalog', () => {
    expect(tierPrice('starter', 1, cat)).toMatchObject({
      price: 149,
      quota: 150,
      periodPrice: 149,
    });
    expect(tierPrice('starter', 12, cat).periodPrice).toBe(1430); // 149 x 12 - 20%
    expect(planPrice(300, 1, cat)).toMatchObject({ price: 599, quota: 600 }); // 300 x ₹2 - ₹1
    expect(topupPrice(100, cat)).toBe(30);
  });

  it('a running plan keeps what it was bought with; once it lapses it is priced from the catalog', () => {
    const bought = {
      createdAt: old,
      planTier: 'starter',
      planCustomers: 100,
      planTerms: termsFor('starter', null, 1), // launch: ₹99, 100 customers and messages
      planStartedAt: '2027-02-20T00:00:00Z',
      messagesLeft: 40,
    };
    expect(planSummary(bought, now, cat)).toMatchObject({
      status: 'active',
      price: 99,
      customers: 100,
      planMessages: 100,
      name: 'Starter',
      left: 40,
    });
    const lapsed = { ...bought, planStartedAt: '2027-01-01T00:00:00Z' };
    expect(planSummary(lapsed, now, cat)).toMatchObject({
      status: 'expired',
      left: 0,
      price: 149,
    });
  });

  it('plans set before terms were kept use the catalog', () => {
    const legacy = {
      createdAt: old,
      planTier: 'starter',
      planStartedAt: '2027-02-20T00:00:00Z',
    };
    expect(planSummary(legacy, now, cat)).toMatchObject({
      status: 'active',
      price: 149,
      planMessages: 150,
    });
  });

  it('the free trial follows the catalog: days and customers', () => {
    const fresh = { createdAt: new Date('2027-02-20'), messagesLeft: 60 };
    expect(planSummary(fresh, now, cat)).toMatchObject({
      status: 'trial',
      customers: 50,
      planMessages: 60,
      left: 60,
      trialDays: 14,
    });
    const ended = planSummary({ createdAt: new Date('2027-02-10') }, now, cat);
    expect(ended.status).toBe('expired');
    expect(planBlockReason(ended, 'bill', 1)).toMatch(/free trial has ended/);
  });

  it('stored terms may come back from the database as text', () => {
    const d = {
      createdAt: old,
      planTier: 'custom',
      planCustomers: 300,
      planTerms: JSON.stringify({
        name: 'Custom',
        customers: 300,
        messages: 900,
        listPrice: 299,
        periodPrice: 299,
      }),
      planStartedAt: '2027-02-20T00:00:00Z',
    };
    expect(planSummary(d, now, cat)).toMatchObject({
      planMessages: 900,
      customers: 300,
      price: 299,
    });
    expect(planSummary({ ...d, planTerms: '{bad' }, now, cat)).toMatchObject({
      planMessages: 600,
      price: 599,
    });
  });
});
