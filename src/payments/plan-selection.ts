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

const TIER_RANK: Record<PlanTier, number> = { starter: 1, standard: 2, custom: 3 };

/**
 * Why a distributor on an active paid plan cannot buy `s`, or null. Plans only go up:
 * no lower tier, no monthly while on yearly, and Custom never below the current customers.
 */
export function downgradeReason(d: PlanFields, s: PlanSelection, now = new Date()): string | null {
  const cur = planSummary(d, now);
  if (cur.status !== 'active' || !cur.tier) return null;
  if (TIER_RANK[s.tier] < TIER_RANK[cur.tier])
    return 'You are on a higher plan. You can switch to a lower plan after it ends.';
  if (s.periodMonths < cur.periodMonths)
    return 'You are on a yearly plan. You can choose another yearly plan, or monthly after it ends.';
  if (s.tier === 'custom' && cur.tier === 'custom' && selectionCustomers(s) < (cur.customers ?? 0))
    return `Choose at least ${cur.customers} customers, the size of your current plan.`;
  return null;
}

/**
 * Unused value (whole ₹, rounded down) of the active paid plan: its period price times the
 * share of the period still left. Deducted from the price of an upgrade.
 */
export function upgradeCredit(d: PlanFields, now = new Date()): number {
  const cur = planSummary(d, now);
  if (cur.status !== 'active' || !cur.renewsAt || !d.planStartedAt || cur.periodPrice <= 0) return 0;
  const start = new Date(d.planStartedAt).getTime();
  const end = new Date(cur.renewsAt).getTime();
  const left = end - now.getTime();
  if (left <= 0 || end <= start) return 0;
  return Math.floor(cur.periodPrice * Math.min(1, left / (end - start)));
}

/** What `s` costs this distributor now: the price, the credit for the current plan, and what to pay. */
export function upgradeQuote(d: PlanFields, s: PlanSelection, now = new Date()) {
  const q = quoteSelection(s);
  const blocked = downgradeReason(d, s, now);
  const credit = blocked ? 0 : Math.min(upgradeCredit(d, now), q.periodPrice);
  const payNow = Math.round((q.periodPrice - credit) * 100) / 100;
  return {
    ...q,
    credit,
    payNow,
    blocked: blocked ?? (payNow < 1 ? 'Your current plan already covers this. Choose a bigger plan.' : null),
  };
}

/**
 * Turn on a paid selection. The new period always starts on the payment day, so the renewal
 * date is simply purchase date + 1 month (or + 1 year). Unused days of an older plan are not
 * carried over (product decision: a predictable renewal date).
 */
export function applySelection(d: PlanFields, s: PlanSelection, now = new Date()) {
  const start = now;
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
