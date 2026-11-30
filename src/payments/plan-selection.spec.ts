import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { planBlockReason, planSummary, type PlanFields } from '../distributors/plan.js';
import { applySelection, parseSelection, quoteSelection, signatureValid } from './plan-selection.js';

const now = new Date('2027-03-01T10:00:00Z');
const old = new Date('2026-01-01T00:00:00Z');
const sel = (b: object) => {
  const s = parseSelection(b);
  if (typeof s === 'string') throw new Error(s);
  return s;
};

describe('plan selection', () => {
  it('prices Starter: ₹150/month, yearly 10% off, no WhatsApp quota', () => {
    expect(quoteSelection(sel({ tier: 'starter' }))).toMatchObject({ price: 150, quota: 0, periodPrice: 150 });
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
    expect(quoteSelection(sel({ tier: 'custom', customers: 100 }))).toMatchObject({ price: 99, quota: 100 });
  });

  it('rejects bad selections', () => {
    expect(parseSelection({ tier: 'gold' })).toBeTypeOf('string');
    expect(parseSelection({ tier: 'starter', periodMonths: 3 })).toBeTypeOf('string');
    expect(parseSelection({ tier: 'custom' })).toBeTypeOf('string');
    expect(parseSelection({ tier: 'custom', customers: 12.5 })).toBeTypeOf('string');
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

describe('signatureValid', () => {
  const secret = 'test-secret';
  const good = createHmac('sha256', secret).update('order_1|pay_1').digest('hex');
  it('accepts the Razorpay signature and rejects anything else', () => {
    expect(signatureValid('order_1', 'pay_1', good, secret)).toBe(true);
    expect(signatureValid('order_1', 'pay_2', good, secret)).toBe(false);
    expect(signatureValid('order_1', 'pay_1', 'short', secret)).toBe(false);
  });
});
