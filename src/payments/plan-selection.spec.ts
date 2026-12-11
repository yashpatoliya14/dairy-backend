import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CATALOG,
  planBlockReason,
  planSummary,
  termsFor,
  type PlanCatalog,
  type PlanFields,
} from '../distributors/plan.js';
import {
  applySelection,
  applyTopup,
  downgradeReason,
  hmacValid,
  isRenewal,
  parseSelection,
  parseTopup,
  resetPlan,
  quoteSelection,
  quoteTopup,
  signatureValid,
  upgradeQuote,
} from './plan-selection.js';

const now = new Date('2027-03-01T10:00:00Z');
const old = new Date('2026-01-01T00:00:00Z');
const sel = (b: object) => {
  const s = parseSelection(b);
  if (typeof s === 'string') throw new Error(s);
  return s;
};

describe('plan selection', () => {
  it('prices Starter ₹99 and Standard ₹199, yearly 10% off', () => {
    expect(quoteSelection(sel({ tier: 'starter' }))).toMatchObject({
      price: 99,
      quota: 100,
      periodPrice: 99,
    });
    expect(
      quoteSelection(sel({ tier: 'starter', periodMonths: 12 })).periodPrice,
    ).toBe(1069);
    expect(quoteSelection(sel({ tier: 'standard' }))).toMatchObject({
      price: 199,
      quota: 200,
    });
    expect(
      quoteSelection(sel({ tier: 'standard', periodMonths: 12 })).periodPrice,
    ).toBe(2149);
  });

  it('prices Custom at ₹1 a customer less ₹1, with 1 message per customer', () => {
    expect(
      quoteSelection(sel({ tier: 'custom', customers: 400 })),
    ).toMatchObject({ price: 399, quota: 400 });
    expect(
      quoteSelection(sel({ tier: 'custom', customers: 300, periodMonths: 12 }))
        .periodPrice,
    ).toBe(3229);
  });

  it('rejects bad selections', () => {
    expect(parseSelection({ tier: 'gold' })).toBeTypeOf('string');
    expect(parseSelection({ tier: 'starter', periodMonths: 3 })).toBeTypeOf(
      'string',
    );
    expect(parseSelection({ tier: 'custom' })).toBeTypeOf('string');
    // Custom is 300, 400, 500... customers.
    expect(parseSelection({ tier: 'custom', customers: 200 })).toMatch(
      /300, 400, 500/,
    );
    expect(parseSelection({ tier: 'custom', customers: 350 })).toMatch(
      /steps of 100/,
    );
    expect(parseSelection({ tier: 'custom', customers: 300 })).toMatchObject({
      customers: 300,
    });
  });

  it('extra messages: at least 100, whole numbers, ₹0.25 each', () => {
    expect(parseTopup({ messages: 50 })).toBeTypeOf('string');
    expect(parseTopup({ messages: 100.5 })).toBeTypeOf('string');
    expect(parseTopup({ messages: 500 })).toBe(500);
    expect(quoteTopup(500)).toEqual({ messages: 500, price: 125 });
  });

  it('applies a paid yearly Starter plan: active, 100 customers, 12 months of messages at once', () => {
    const d: PlanFields = { createdAt: old };
    applySelection(d, sel({ tier: 'starter', periodMonths: 12 }), now);
    const p = planSummary(d, now);
    expect(p).toMatchObject({
      status: 'active',
      tier: 'starter',
      customers: 100,
      quota: 1200,
      periodMonths: 12,
    });
    expect(planBlockReason(p, 'daily', 1)).toBeNull();
  });

  it('top-ups add to the balance and do not reset with the month', () => {
    const d: PlanFields = { createdAt: old };
    applySelection(d, sel({ tier: 'standard' }), now);
    applyTopup(d, 300);
    applyTopup(d, 200);
    expect(planSummary(d, now).quota).toBe(700);
    expect(planSummary(d, new Date('2027-03-31T10:00:00Z')).quota).toBe(700);
  });

  it('a renewal adds the plan messages to what is left and counts use afresh', () => {
    const d: PlanFields = { createdAt: old };
    applySelection(d, sel({ tier: 'standard' }), now);
    d.messagesLeft = 30;
    d.messagesUsed = 170;
    applySelection(
      d,
      sel({ tier: 'standard' }),
      new Date('2027-04-01T10:00:00Z'),
    );
    expect(d).toMatchObject({ messagesLeft: 230, messagesUsed: 0 });
  });

  it('an upgrade mid-period drops the old plan messages its credit refunded, keeping top-ups', () => {
    const d: PlanFields = { createdAt: old };
    applySelection(d, sel({ tier: 'standard' }), now); // 200 messages, 31-day period
    applyTopup(d, 100);
    d.messagesLeft! -= 50;
    d.messagesUsed = 50; // 250 left
    const half = new Date(now.getTime() + 15.5 * 86_400_000);
    applySelection(d, sel({ tier: 'custom', customers: 300 }), half);
    expect(d).toMatchObject({ messagesLeft: 450, messagesUsed: 0 }); // 250 - 100 unused + 300
  });
});

describe('plan period', () => {
  const day = 86_400_000;

  it('expires a paid plan at its renewal date and keeps the tier for the renew button', () => {
    const d: PlanFields = { createdAt: old };
    applySelection(d, sel({ tier: 'standard' }), now); // 2027-03-01 -> renews 2027-04-01
    expect(planSummary(d, new Date('2027-03-31T10:00:00Z')).status).toBe(
      'active',
    );
    const p = planSummary(d, new Date('2027-04-01T10:00:01Z'));
    expect(p).toMatchObject({
      status: 'expired',
      tier: 'standard',
      quota: 0,
      renewsAt: '2027-04-01T10:00:00.000Z',
    });
    expect(p.features).toMatchObject({ monthly: false, weekly: false });
    expect(planBlockReason(p, 'bill', 1)).toMatch(/plan has ended/);
  });

  it('a new plan starts on the purchase date; the same plan bought early is added after the current one', () => {
    const d: PlanFields = { createdAt: old };
    applySelection(d, sel({ tier: 'standard' }), now); // renews 2027-04-01
    const later = new Date(now.getTime() + 20 * day); // 2027-03-21, 11 days still left
    applySelection(d, sel({ tier: 'standard' }), later); // same plan: a renewal
    expect(planSummary(d, later)).toMatchObject({
      status: 'active',
      tier: 'standard',
      renewsAt: '2027-05-01T10:00:00.000Z',
    });
    applySelection(
      d,
      sel({ tier: 'custom', customers: 5000, periodMonths: 12 }),
      later,
    );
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

describe('test reset', () => {
  it('clears plan, extra messages and usage, and restarts the free trial', () => {
    const d: PlanFields = { createdAt: old };
    applySelection(
      d,
      sel({ tier: 'custom', customers: 500, periodMonths: 12 }),
      now,
    );
    applyTopup(d, 1000);
    d.messagesUsed = 400;
    resetPlan(d, now);
    const p = planSummary(d, now);
    expect(p).toMatchObject({
      status: 'trial',
      tier: null,
      customers: 100,
      quota: 100,
      used: 0,
      left: 100,
    });
    // After a reset any plan can be bought again: nothing is a downgrade any more.
    expect(downgradeReason(d, sel({ tier: 'starter' }), now)).toBeNull();
  });
});

describe('upgrades', () => {
  const day = 86_400_000;

  it('hides lower tiers, monthly-while-yearly and smaller Custom plans', () => {
    const d: PlanFields = { createdAt: old };
    applySelection(d, sel({ tier: 'standard' }), now);
    expect(downgradeReason(d, sel({ tier: 'starter' }), now)).toMatch(
      /higher plan/,
    );
    expect(
      downgradeReason(d, sel({ tier: 'standard', periodMonths: 12 }), now),
    ).toBeNull();
    expect(
      downgradeReason(d, sel({ tier: 'custom', customers: 400 }), now),
    ).toBeNull();
    applySelection(d, sel({ tier: 'standard', periodMonths: 12 }), now);
    expect(downgradeReason(d, sel({ tier: 'standard' }), now)).toMatch(
      /yearly plan/,
    );
    applySelection(
      d,
      sel({ tier: 'custom', customers: 500, periodMonths: 12 }),
      now,
    );
    expect(
      downgradeReason(
        d,
        sel({ tier: 'custom', customers: 400, periodMonths: 12 }),
        now,
      ),
    ).toMatch(/at least 500/);
  });

  it('monthly to yearly: charges the yearly price minus the unused part of the month', () => {
    const d: PlanFields = { createdAt: old };
    applySelection(d, sel({ tier: 'standard' }), now); // ₹199, 2027-03-01 -> 2027-04-01 (31 days)
    const later = new Date(now.getTime() + 10 * day); // 21 of 31 days left
    const q = upgradeQuote(
      d,
      sel({ tier: 'standard', periodMonths: 12 }),
      later,
    );
    expect(q.credit).toBe(134); // ₹199 × 21/31 = ₹134.8, rounded down
    expect(q.payNow).toBe(2149 - 134);
    expect(q.blocked).toBeNull();
  });

  it('switching tier: the current plan’s unused value is credited', () => {
    const d: PlanFields = { createdAt: old };
    applySelection(d, sel({ tier: 'starter' }), now); // ₹99
    const q = upgradeQuote(d, sel({ tier: 'standard' }), now); // nothing used yet
    expect(q.credit).toBe(99);
    expect(q.payNow).toBe(100);
  });

  it('no credit on a trial or expired plan, and downgrades are blocked', () => {
    const fresh: PlanFields = { createdAt: now };
    expect(upgradeQuote(fresh, sel({ tier: 'standard' }), now)).toMatchObject({
      credit: 0,
      payNow: 199,
      blocked: null,
    });
    const d: PlanFields = { createdAt: old };
    applySelection(d, sel({ tier: 'standard' }), now);
    expect(upgradeQuote(d, sel({ tier: 'starter' }), now).blocked).toMatch(
      /higher plan/,
    );
    const lapsed = new Date('2027-06-01T00:00:00Z');
    expect(upgradeQuote(d, sel({ tier: 'starter' }), lapsed)).toMatchObject({
      credit: 0,
      blocked: null,
    });
  });

  it('the same running plan again is a renewal at full price from the renewal date, never "pay ₹1"', () => {
    const d: PlanFields = { createdAt: old };
    applySelection(d, sel({ tier: 'standard', periodMonths: 12 }), now); // just paid ₹2149
    expect(
      upgradeQuote(d, sel({ tier: 'standard', periodMonths: 12 }), now),
    ).toMatchObject({
      credit: 0,
      payNow: 2149,
      renewal: true,
      startsAt: '2028-03-01T10:00:00.000Z',
      blocked: null,
    });
    // Another period or tier is not the same plan: the usual upgrade with credit.
    const up = upgradeQuote(d, sel({ tier: 'custom', customers: 300, periodMonths: 12 }), now);
    expect(up).toMatchObject({ renewal: false, startsAt: null });
    expect(up.credit).toBe(2149);
  });

  it('Custom is the same plan only with the same customers', () => {
    const d: PlanFields = { createdAt: old };
    applySelection(d, sel({ tier: 'custom', customers: 300 }), now);
    expect(isRenewal(d, sel({ tier: 'custom', customers: 300 }), now)).toBe(true);
    expect(isRenewal(d, sel({ tier: 'custom', customers: 400 }), now)).toBe(false);
    expect(
      isRenewal(d, sel({ tier: 'custom', customers: 300, periodMonths: 12 }), now),
    ).toBe(false);
    // A lapsed plan is bought again from the payment day, not renewed from the past.
    expect(
      isRenewal(d, sel({ tier: 'custom', customers: 300 }), new Date('2027-06-01T00:00:00Z')),
    ).toBe(false);
  });

  it('a renewal adds its messages, keeps what is left, and an upgrade later credits both paid periods', () => {
    const d: PlanFields = { createdAt: old };
    applySelection(d, sel({ tier: 'starter' }), now); // ₹99, 100 messages, to 2027-04-01
    d.messagesLeft = 60;
    d.messagesUsed = 40;
    applySelection(d, sel({ tier: 'starter' }), now); // renewal: 2027-04-01 -> 2027-05-01
    expect(d).toMatchObject({ messagesLeft: 160, messagesUsed: 0 });
    expect(planSummary(d, now).renewsAt).toBe('2027-05-01T10:00:00.000Z');
    expect(planSummary(d, new Date('2027-04-15T00:00:00Z')).status).toBe('active');
    // 61 paid days left of a 30-day period: ₹99 × 61/30 = ₹201.3, rounded down.
    expect(upgradeQuote(d, sel({ tier: 'standard', periodMonths: 12 }), now).credit).toBe(201);
  });
});

describe('signatureValid', () => {
  const secret = 'test-secret';
  const good = createHmac('sha256', secret)
    .update('order_1|pay_1')
    .digest('hex');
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

describe('plan catalog rules for buying', () => {
  const edit = (f: (c: PlanCatalog) => void) => {
    const c = structuredClone(DEFAULT_CATALOG) as PlanCatalog;
    f(c);
    return c;
  };

  it('a plan that is not on sale cannot be bought or renewed', () => {
    const cat = edit((c) => (c.plans.starter.active = false));
    expect(parseSelection({ tier: 'starter' }, cat)).toMatch(/not offered/);
    expect(parseSelection({ tier: 'standard' }, cat)).toMatchObject({
      tier: 'standard',
    });
  });

  it('yearly can be switched off', () => {
    const cat = edit((c) => (c.yearly.active = false));
    expect(parseSelection({ tier: 'standard', periodMonths: 12 }, cat)).toMatch(
      /Yearly plans are not offered/,
    );
    expect(
      parseSelection({ tier: 'standard', periodMonths: 1 }, cat),
    ).toMatchObject({ periodMonths: 1 });
  });

  it('Custom sizes follow the catalog; the size a dairy has now can always be renewed', () => {
    const cat = edit((c) =>
      Object.assign(c.plans.custom, {
        minCustomers: 250,
        step: 50,
        maxCustomers: 1000,
      }),
    );
    expect(
      parseSelection({ tier: 'custom', customers: 300 }, cat),
    ).toMatchObject({ customers: 300 });
    expect(parseSelection({ tier: 'custom', customers: 275 }, cat)).toMatch(
      /250, 300, 350/,
    );
    expect(parseSelection({ tier: 'custom', customers: 1050 }, cat)).toMatch(
      /up to 1000/,
    );
    // Set by an admin at 1234 customers: renewing that size is fine, other odd sizes are not.
    const mine = { planTier: 'custom', planCustomers: 1234 };
    expect(
      parseSelection({ tier: 'custom', customers: 1234 }, cat, mine),
    ).toMatchObject({ customers: 1234 });
    expect(
      parseSelection({ tier: 'custom', customers: 1235 }, cat, mine),
    ).toMatch(/steps of 50/);
  });

  it('extra messages: off switch, the smallest pack is the minimum, price per message', () => {
    expect(
      parseTopup(
        { messages: 500 },
        edit((c) => (c.topup.active = false)),
      ),
    ).toMatch(/not available/);
    const cat = edit((c) =>
      Object.assign(c.topup, { packs: [200, 1000], pricePerMessage: 0.3 }),
    );
    expect(parseTopup({ messages: 100 }, cat)).toMatch(/from 200/);
    expect(parseTopup({ messages: 200 }, cat)).toBe(200);
    expect(quoteTopup(1000, cat)).toEqual({ messages: 1000, price: 300 });
  });

  it('a paid order turns on the terms it was quoted, even if the catalog changed before payment', () => {
    const quoted = termsFor('standard', null, 12); // ₹199, 200 customers, 200 messages a month
    const d: PlanFields = { createdAt: old, messagesLeft: 0 };
    const later = edit((c) =>
      Object.assign(c.plans.standard, {
        price: 249,
        messages: 150,
        customers: 180,
      }),
    );
    const s = {
      tier: 'standard' as const,
      periodMonths: 12,
      customers: null,
      terms: quoted,
    };
    applySelection(d, s, now);
    expect(d.planCustomers).toBe(200);
    expect(planSummary(d, now, later)).toMatchObject({
      left: 2400,
      customers: 200,
      periodPrice: 2149,
    });
  });

  it('plan messages follow the catalog messages, not the customer count', () => {
    const d: PlanFields = { createdAt: old, messagesLeft: 10 };
    const cat = edit((c) => (c.plans.starter.messages = 150));
    applySelection(
      d,
      {
        tier: 'starter',
        periodMonths: 1,
        customers: null,
        terms: termsFor('starter', null, 1, cat),
      },
      now,
    );
    expect(d.messagesLeft).toBe(160);
  });
});
