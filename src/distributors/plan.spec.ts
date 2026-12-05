import { describe, expect, it } from 'vitest';
import {
  istDayOf,
  planBlockReason,
  planPrice,
  planSummary,
  quotaMonthOf,
  tierPrice,
  topupPrice,
} from './plan.js';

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
