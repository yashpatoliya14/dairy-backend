import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { planBlockReason, planSummary, type PlanFields } from '../distributors/plan.js';
import { applySelection, downgradeReason, hmacValid, parseSelection, quoteSelection, signatureValid, upgradeQuote } from './plan-selection.js';

const now = new Date('2027-03-01T10:00:00Z');
const old = new Date('2026-01-01T00:00:00Z');
const sel = (b: object) => {
  const s = parseSelection(b);
  if (typeof s === 'string') throw new Error(s);
  return s;
};

describe('plan selection', () => {
  it('prices Starter: ₹149/month, yearly ₹135/month, no WhatsApp quota', () => {
    expect(quoteSelection(sel({ tier: 'starter' }))).toMatchObject({ price: 149, quota: 0, periodPrice: 149 });
    expect(quoteSelection(sel({ tier: 'starter', periodMonths: 12 }))).toMatchObject({ price: 135, periodPrice: 1620 });
    expect(quoteSelection(sel({ tier: 'starter', periodMonths: 12 })).periodPrice).toBe(1620);
    expect(sel({ tier: 'starter', weekly: true }).weekly).toBe(false);
  });

  it('prices Standard: ₹299, ₹399 with weekly bills, yearly 15% off', () => {
    expect(quoteSelection(sel({ tier: 'standard' }))).toMatchObject({ price: 299, quota: 300 });
    expect(quoteSelection(sel({ tier: 'standard', weekly: true }))).toMatchObject({ price: 399, quota: 1200 });
    expect(quoteSelection(sel({ tier: 'standard', periodMonths: 12 })).periodPrice).toBe(3050);
    expect(quoteSelection(sel({ tier: 'standard', weekly: true, periodMonths: 12 })).periodPrice).toBe(4070);
  });

  it('prices Custom with the admin per-100 rates', () => {
    expect(quoteSelection(sel({ tier: 'custom', customers: 400 }))).toMatchObject({ price: 396, quota: 400 });
  });

  it('rejects bad selections', () => {
    expect(parseSelection({ tier: 'gold' })).toBeTypeOf('string');
    expect(parseSelection({ tier: 'starter', periodMonths: 3 })).toBeTypeOf('string');
    expect(parseSelection({ tier: 'custom' })).toBeTypeOf('string');
    expect(parseSelection({ tier: 'custom', customers: 12.5 })).toBeTypeOf('string');
    // Custom is for more than Standard's 300 customers.
    expect(parseSelection({ tier: 'custom', customers: 300 })).toMatch(/start at 301/);
    expect(parseSelection({ tier: 'custom', customers: 301 })).toMatchObject({ customers: 301 });
  });

  it('applies a paid Starter plan: active, 150 customers, WhatsApp sends blocked', () => {
    const d: PlanFields = { createdAt: old };
    applySelection(d, sel({ tier: 'starter', periodMonths: 12 }), now);
    const p = planSummary(d, now);
    expect(p).toMatchObject({ status: 'active', tier: 'starter', customers: 150, quota: 0, periodMonths: 12 });
    expect(p.features.monthly).toBe(false);
    expect(planBlockReason(p, 'bill', 1)).toMatch(/not in your plan/);
  });

  it('applies Standard weekly: monthly + weekly bills', () => {
    const d: PlanFields = { createdAt: old };
    applySelection(d, sel({ tier: 'standard', weekly: true }), now);
    const p = planSummary(d, now);
    expect(p.features).toMatchObject({ monthly: true, weekly: true, daily: false });
    expect(planBlockReason(p, 'bill', 1)).toBeNull();
  });
});

describe('plan period', () => {
  const day = 86_400_000;

  it('expires a paid plan at its renewal date and keeps the tier for the renew button', () => {
    const d: PlanFields = { createdAt: old };
    applySelection(d, sel({ tier: 'standard' }), now); // 2027-03-01 -> renews 2027-04-01
    expect(planSummary(d, new Date('2027-03-31T10:00:00Z')).status).toBe('active');
    const p = planSummary(d, new Date('2027-04-01T10:00:01Z'));
    expect(p).toMatchObject({ status: 'expired', tier: 'standard', quota: 0, renewsAt: '2027-04-01T10:00:00.000Z' });
    expect(p.features).toMatchObject({ monthly: false, weekly: false });
    expect(planBlockReason(p, 'bill', 1)).toMatch(/plan has ended/);
  });

  it('renewal is always the purchase date plus the period, even with days left', () => {
    const d: PlanFields = { createdAt: old };
    applySelection(d, sel({ tier: 'standard' }), now); // renews 2027-04-01
    const later = new Date(now.getTime() + 20 * day); // 2027-03-21, 11 days still left
    applySelection(d, sel({ tier: 'standard' }), later);
    expect(planSummary(d, later).renewsAt).toBe('2027-04-21T10:00:00.000Z');
    applySelection(d, sel({ tier: 'custom', customers: 5000, periodMonths: 12 }), later);
    applySelection(d, sel({ tier: 'starter', periodMonths: 12 }), later);
    expect(planSummary(d, later).renewsAt).toBe('2028-03-21T10:00:00.000Z');
  });

  it('a lapsed plan restarts from the payment day', () => {
    const d: PlanFields = { createdAt: old };
    applySelection(d, sel({ tier: 'starter' }), now);
    const late = new Date('2027-06-01T00:00:00Z');
    applySelection(d, sel({ tier: 'starter' }), late);
    expect(new Date(d.planStartedAt!).getTime()).toBe(late.getTime());
  });
});

describe('upgrades', () => {
  const day = 86_400_000;

  it('hides lower tiers, monthly-while-yearly and smaller Custom plans', () => {
    const d: PlanFields = { createdAt: old };
    applySelection(d, sel({ tier: 'standard' }), now);
    expect(downgradeReason(d, sel({ tier: 'starter' }), now)).toMatch(/higher plan/);
    expect(downgradeReason(d, sel({ tier: 'standard', periodMonths: 12 }), now)).toBeNull();
    expect(downgradeReason(d, sel({ tier: 'custom', customers: 400 }), now)).toBeNull();
    applySelection(d, sel({ tier: 'standard', periodMonths: 12 }), now);
    expect(downgradeReason(d, sel({ tier: 'standard' }), now)).toMatch(/yearly plan/);
    applySelection(d, sel({ tier: 'custom', customers: 500, periodMonths: 12 }), now);
    expect(downgradeReason(d, sel({ tier: 'custom', customers: 400, periodMonths: 12 }), now)).toMatch(/at least 500/);
  });

  it('monthly to yearly: charges the yearly price minus the unused part of the month', () => {
    const d: PlanFields = { createdAt: old };
    applySelection(d, sel({ tier: 'standard' }), now); // ₹299, 2027-03-01 -> 2027-04-01 (31 days)
    const later = new Date(now.getTime() + 10 * day); // 21 of 31 days left
    const q = upgradeQuote(d, sel({ tier: 'standard', periodMonths: 12 }), later);
    expect(q.credit).toBe(202); // ₹299 × 21/31 = ₹202.6, rounded down
    expect(q.payNow).toBe(3050 - 202);
    expect(q.blocked).toBeNull();
  });

  it('switching tier: the current plan’s unused value is credited', () => {
    const d: PlanFields = { createdAt: old };
    applySelection(d, sel({ tier: 'starter' }), now); // ₹149
    const q = upgradeQuote(d, sel({ tier: 'standard' }), now); // nothing used yet
    expect(q.credit).toBe(149);
    expect(q.payNow).toBe(150);
  });

  it('no credit on a trial or expired plan, and downgrades are blocked', () => {
    const fresh: PlanFields = { createdAt: now };
    expect(upgradeQuote(fresh, sel({ tier: 'standard' }), now)).toMatchObject({ credit: 0, payNow: 299, blocked: null });
    const d: PlanFields = { createdAt: old };
    applySelection(d, sel({ tier: 'standard' }), now);
    expect(upgradeQuote(d, sel({ tier: 'starter' }), now).blocked).toMatch(/higher plan/);
    const lapsed = new Date('2027-06-01T00:00:00Z');
    expect(upgradeQuote(d, sel({ tier: 'starter' }), lapsed)).toMatchObject({ credit: 0, blocked: null });
  });

  it('blocks a switch the current credit already covers', () => {
    const d: PlanFields = { createdAt: old };
    applySelection(d, sel({ tier: 'standard', weekly: true }), now); // ₹399
    expect(upgradeQuote(d, sel({ tier: 'standard' }), now).blocked).toMatch(/already covers/);
  });
});

describe('signatureValid', () => {
  const secret = 'test-secret';
  const good = createHmac('sha256', secret).update('order_1|pay_1').digest('hex');
  it('accepts the Razorpay signature and rejects anything else', () => {
    expect(signatureValid('order_1', 'pay_1', good, secret)).toBe(true);
    expect(signatureValid('order_1', 'pay_2', good, secret)).toBe(false);
    expect(signatureValid('order_1', 'pay_1', 'short', secret)).toBe(false);
  });
});

describe('hmacValid', () => {
  it('checks a webhook body signature', () => {
    const body = Buffer.from('{"event":"order.paid"}');
    const sig = createHmac('sha256', 'wh').update(body).digest('hex');
    expect(hmacValid(body, sig, 'wh')).toBe(true);
    expect(hmacValid(body, sig, 'other')).toBe(false);
  });
});
