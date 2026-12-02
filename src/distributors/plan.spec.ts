import { describe, expect, it } from 'vitest';
import { istDayOf, planBlockReason, planPrice, planSummary, quotaMonthOf } from './plan.js';

const now = new Date('2027-03-01T10:00:00Z');
const old = new Date('2026-01-01T00:00:00Z');

describe('plan', () => {
  it('monthly-only 100 customers = 100 messages, ₹99', () => {
    expect(planPrice(100, {})).toMatchObject({
      price: 99, quota: 100, whatsappCost: 15, margin: 84, marginPercent: 85, periodPrice: 99,
    });
  });

  it('adds add-ons per 100 customers and charges QR difference', () => {
    const p = planPrice(200, { planWeekly: true, planDaily: true, planQr: true });
    expect(p.price).toBe((99 + 99 + 899 + 100) * 2);
    expect(p.quota).toBe((100 + 300 + 3000) * 2);
    expect(p.whatsappCost).toBe(6800 * 0.15 + 200 * 0.6);
  });

  it('longer periods discount the bill but keep a monthly quota', () => {
    expect(planPrice(100, {}, 3).periodPrice).toBe(282); // 297 - 5%
    expect(planPrice(100, {}, 6).periodPrice).toBe(535); // 594 - 10%
    const year = planPrice(100, {}, 12);
    expect(year.periodPrice).toBe(990); // 2 months free
    expect(year.quota).toBe(100);
    expect(year.periodMargin).toBe(990 - 15 * 12);
  });

  it('renewal date follows the period', () => {
    const p = planSummary({ createdAt: old, planCustomers: 100, planPeriodMonths: 6, planStartedAt: '2027-01-15T00:00:00Z' }, now);
    expect(p.renewsAt?.slice(0, 7)).toBe('2027-07');
    expect(p.periodLabel).toBe('6 months');
  });

  it('trial gives everything with 300 messages for 30 days, then expires', () => {
    const trial = planSummary({ createdAt: new Date('2027-02-10') }, now);
    expect(trial.status).toBe('trial');
    expect(trial.quota).toBe(300);
    expect(trial.features.daily).toBe(true);

    const expired = planSummary({ createdAt: old }, now);
    expect(expired.status).toBe('expired');
    expect(planBlockReason(expired, 'bill', 1)).toMatch(/trial has ended/);
  });

  it('blocks daily on a monthly plan and enforces quota', () => {
    const month = quotaMonthOf(now);
    const plan = planSummary({ createdAt: old, planCustomers: 100, quotaMonth: month, quotaUsed: 99 }, now);
    expect(planBlockReason(plan, 'daily', 1)).toMatch(/not in your plan/);
    expect(planBlockReason(plan, 'bill', 1)).toBeNull();
    expect(planBlockReason(plan, 'bill', 2)).toMatch(/99\/100/);
  });

  it('weekly and bi-weekly bills need their add-on', () => {
    const plan = planSummary({ createdAt: old, planCustomers: 100, planWeekly: true }, now);
    expect(planBlockReason(plan, 'weekly', 1)).toBeNull();
    expect(planBlockReason(plan, 'biweekly', 1)).toMatch(/Bi-weekly WhatsApp bills are not in your plan/);
    const standard = planSummary({ createdAt: old, planTier: 'standard' }, now);
    expect(planBlockReason(standard, 'weekly', 1)).toMatch(/Weekly WhatsApp bills/);
  });

  it('accounts older than launch get 30 days from launch', () => {
    const p = planSummary({ createdAt: old }, new Date('2026-12-20T00:00:00Z'));
    expect(p.status).toBe('trial');
  });

  it('resets usage in a new month and ignores invalid customer counts', () => {
    expect(planSummary({ createdAt: old, planCustomers: 100, quotaMonth: '2027-02', quotaUsed: 100 }, now).used).toBe(0);
    expect(planSummary({ createdAt: old, planCustomers: 0 }, now).status).toBe('expired');
    expect(planSummary({ createdAt: old, planCustomers: 12.5 }, now).status).toBe('expired');
  });

  it('prices any customer count pro-rata and rounds quota up', () => {
    const p = planPrice(150, { planWeekly: true });
    expect(p.price).toBe(297); // (99 + 99) * 1.5
    expect(p.quota).toBe(600);
    expect(planPrice(37, {}).quota).toBe(37);
    expect(planPrice(33, { planBiweekly: true }).quota).toBe(66);
    expect(planSummary({ createdAt: old, planCustomers: 150 }, now).status).toBe('active');
  });
});

describe('istDayOf', () => {
  it('rolls to the next day at midnight India time', () => {
    expect(istDayOf(new Date('2026-12-02T18:29:00Z'))).toBe('2026-12-02');
    expect(istDayOf(new Date('2026-12-02T18:30:00Z'))).toBe('2026-12-03');
  });
});
