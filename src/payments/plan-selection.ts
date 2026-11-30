// What a dairy picks in the app, validated and priced on the server (the app's price is never trusted).
import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  PLAN_MAX_CUSTOMERS,
  PLAN_PERIODS,
  PLAN_TIERS,
  type PlanFields,
  type PlanTier,
  TIER_PERIODS,
  isFixedTier,
  isPlanCustomers,
  planPrice,
  tierPrice,
} from '../distributors/plan.js';

export interface PlanSelection {
  tier: PlanTier;
  periodMonths: number;
  customers: number | null; // custom only
  weekly: boolean;
  biweekly: boolean;
  daily: boolean;
  qr: boolean;
}

/** Returns the selection, or a user-facing error message. */
export function parseSelection(b: any): PlanSelection | string {
  const tier = b?.tier;
  const periodMonths = Number(b?.periodMonths ?? 1);
  if (isFixedTier(tier)) {
    if (!TIER_PERIODS.includes(periodMonths)) return 'periodMonths must be 1 or 12';
    const weekly = b?.weekly === true && PLAN_TIERS[tier].bills;
    return { tier, periodMonths, customers: null, weekly, biweekly: false, daily: false, qr: false };
  }
  if (tier !== 'custom') return 'tier must be starter, standard or custom';
  if (!PLAN_PERIODS[periodMonths]) return `periodMonths must be one of ${Object.keys(PLAN_PERIODS).join(', ')}`;
  if (!isPlanCustomers(b?.customers)) return `customers must be a whole number from 1 to ${PLAN_MAX_CUSTOMERS}`;
  return {
    tier,
    periodMonths,
    customers: b.customers,
    weekly: b?.weekly === true,
    biweekly: b?.biweekly === true,
    daily: b?.daily === true,
    qr: b?.qr === true,
  };
}

export function quoteSelection(s: PlanSelection) {
  return isFixedTier(s.tier)
    ? tierPrice(s.tier, s.weekly, s.periodMonths)
    : planPrice(s.customers!, { planWeekly: s.weekly, planBiweekly: s.biweekly, planDaily: s.daily, planQr: s.qr }, s.periodMonths);
}

/** Turn on a paid selection; the billing period starts now. */
export function applySelection(d: PlanFields, s: PlanSelection, now = new Date()) {
  d.planTier = s.tier;
  d.planCustomers = isFixedTier(s.tier) ? PLAN_TIERS[s.tier].customers : s.customers;
  d.planWeekly = s.weekly;
  d.planBiweekly = s.biweekly;
  d.planDaily = s.daily;
  d.planQr = s.qr;
  d.planPeriodMonths = s.periodMonths;
  d.planStartedAt = now;
}

/** Razorpay checkout signature: HMAC-SHA256(order_id|payment_id) with the key secret, compared in constant time. */
export function signatureValid(orderId: string, paymentId: string, signature: string, secret: string) {
  const expected = Buffer.from(createHmac('sha256', secret).update(`${orderId}|${paymentId}`).digest('hex'));
  const got = Buffer.from(signature);
  return expected.length === got.length && timingSafeEqual(expected, got);
}
