// What a dairy picks in the app, validated and priced on the server (the app's price is never trusted).
import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  CUSTOM_MIN_CUSTOMERS,
  PLAN_MAX_CUSTOMERS,
  PLAN_PERIODS,
  PLAN_TIERS,
  type PlanFields,
  type PlanTier,
  TIER_PERIODS,
  isFixedTier,
  isPlanCustomers,
  planPrice,
  planSummary,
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
  if (b.customers < CUSTOM_MIN_CUSTOMERS)
    return `Custom plans start at ${CUSTOM_MIN_CUSTOMERS} customers. For up to 300 customers choose Standard.`;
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

/**
 * Turn on a paid selection. Unused days of a running plan carry over, scaled by price
 * (same plan: the new period starts when the old one ends), so paying early never loses money.
 * Moving to a cheaper plan keeps the days as they are instead of multiplying them: otherwise
 * a few switches from a large Custom plan to Starter pushed renewal decades ahead.
 */
export function applySelection(d: PlanFields, s: PlanSelection, now = new Date()) {
  const current = planSummary(d, now);
  let start = now;
  if (current.status === 'active' && current.renewsAt && current.price > 0) {
    const left = new Date(current.renewsAt).getTime() - now.getTime();
    const scale = Math.min(1, current.price / quoteSelection(s).price);
    start = new Date(now.getTime() + Math.max(0, left) * scale);
  }
  d.planTier = s.tier;
  d.planCustomers = selectionCustomers(s);
  d.planWeekly = s.weekly;
  d.planBiweekly = s.biweekly;
  d.planDaily = s.daily;
  d.planQr = s.qr;
  d.planPeriodMonths = s.periodMonths;
  d.planStartedAt = start;
}

/** Hex HMAC-SHA256 of `payload` with `secret`, compared in constant time. */
export function hmacValid(payload: string | Buffer, signature: string, secret: string) {
  const expected = Buffer.from(createHmac('sha256', secret).update(payload).digest('hex'));
  const got = Buffer.from(signature);
  return expected.length === got.length && timingSafeEqual(expected, got);
}

/** Razorpay checkout signature: HMAC of "order_id|payment_id" with the key secret. */
export const signatureValid = (orderId: string, paymentId: string, signature: string, secret: string) =>
  hmacValid(`${orderId}|${paymentId}`, signature, secret);

/** Customers a selection allows. */
export const selectionCustomers = (s: PlanSelection) =>
  isFixedTier(s.tier) ? PLAN_TIERS[s.tier].customers : s.customers!;
