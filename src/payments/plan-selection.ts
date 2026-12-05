// What a dairy picks in the app, validated and priced on the server (the app's price is never trusted).
import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  CUSTOM_MIN_CUSTOMERS,
  CUSTOM_STEP,
  PLAN_MAX_CUSTOMERS,
  PLAN_PERIODS,
  PLAN_TIERS,
  TRIAL_QUOTA,
  type PlanFields,
  type PlanTier,
  TIER_PERIODS,
  TOPUP_MAX,
  TOPUP_MIN,
  isFixedTier,
  planPrice,
  planSummary,
  tierPrice,
  topupPrice,
} from '../distributors/plan.js';

export interface PlanSelection {
  tier: PlanTier;
  periodMonths: number;
  customers: number | null; // custom only: 300, 400, 500...
}

/** Returns the selection, or a user-facing error message. */
export function parseSelection(b: any): PlanSelection | string {
  const tier = b?.tier;
  const periodMonths = Number(b?.periodMonths ?? 1);
  if (tier !== 'custom' && !isFixedTier(tier))
    return 'tier must be starter, standard or custom';
  if (!TIER_PERIODS.includes(periodMonths) || !PLAN_PERIODS[periodMonths])
    return 'periodMonths must be 1 or 12';
  if (isFixedTier(tier)) return { tier, periodMonths, customers: null };
  const n = b?.customers;
  if (
    !Number.isInteger(n) ||
    n < CUSTOM_MIN_CUSTOMERS ||
    n > PLAN_MAX_CUSTOMERS ||
    n % CUSTOM_STEP !== 0
  )
    return `Custom plans are for ${CUSTOM_MIN_CUSTOMERS}, ${CUSTOM_MIN_CUSTOMERS + CUSTOM_STEP}, ${CUSTOM_MIN_CUSTOMERS + 2 * CUSTOM_STEP}... customers (steps of ${CUSTOM_STEP}).`;
  return { tier, periodMonths, customers: n };
}

/** Extra messages (they never expire): a whole number of messages, at least TOPUP_MIN. */
export function parseTopup(b: any): number | string {
  const n = b?.messages;
  if (!Number.isInteger(n) || n < TOPUP_MIN || n > TOPUP_MAX)
    return `messages must be a whole number from ${TOPUP_MIN} to ${TOPUP_MAX}`;
  return n;
}

/** Price of a message top-up.
 */
export const quoteTopup = (messages: number) => ({
  messages,
  price: topupPrice(messages),
});

/** Price of a plan selection.
 */
export function quoteSelection(s: PlanSelection) {
  return isFixedTier(s.tier)
    ? tierPrice(s.tier, s.periodMonths)
    : planPrice(s.customers!, s.periodMonths);
}

const TIER_RANK: Record<PlanTier, number> = {
  starter: 1,
  standard: 2,
  custom: 3,
};

/**
 * Why a distributor on an active paid plan cannot buy `s`, or null. Plans only go up:
 * no lower tier, no monthly while on yearly, and Custom never below the current customers.
 */
export function downgradeReason(
  d: PlanFields,
  s: PlanSelection,
  now = new Date(),
): string | null {
  const cur = planSummary(d, now);
  if (cur.status !== 'active' || !cur.tier) return null;
  if (TIER_RANK[s.tier] < TIER_RANK[cur.tier])
    return 'You are on a higher plan. You can switch to a lower plan after it ends.';
  if (s.periodMonths < cur.periodMonths)
    return 'You are on a yearly plan. You can choose another yearly plan, or monthly after it ends.';
  if (
    s.tier === 'custom' &&
    cur.tier === 'custom' &&
    selectionCustomers(s) < (cur.customers ?? 0)
  )
    return `Choose at least ${cur.customers} customers, the size of your current plan.`;
  return null;
}

/** Share (0..1) of the active paid plan's period still left; 0 when there is no such plan. */
function periodShareLeft(d: PlanFields, now: Date): number {
  const cur = planSummary(d, now);
  if (cur.status !== 'active' || !cur.renewsAt || !d.planStartedAt) return 0;
  const start = new Date(d.planStartedAt).getTime();
  const end = new Date(cur.renewsAt).getTime();
  const left = end - now.getTime();
  if (left <= 0 || end <= start) return 0;
  return Math.min(1, left / (end - start));
}

/**
 * Unused value (whole ₹, rounded down) of the active paid plan: its period price times the
 * share of the period still left. Deducted from the price of an upgrade.
 */
export function upgradeCredit(d: PlanFields, now = new Date()): number {
  const cur = planSummary(d, now);
  if (cur.periodPrice <= 0) return 0;
  return Math.floor(cur.periodPrice * periodShareLeft(d, now));
}

/** The active plan's messages for the unused share of its period: refunded by the upgrade credit. */
export function unusedPlanMessages(d: PlanFields, now = new Date()): number {
  const share = periodShareLeft(d, now);
  if (!share || !d.planCustomers) return 0;
  return Math.floor(d.planCustomers * (d.planPeriodMonths || 1) * share);
}

/** What `s` costs this distributor now: the price, the credit for the current plan, and what to pay. */
export function upgradeQuote(
  d: PlanFields,
  s: PlanSelection,
  now = new Date(),
) {
  const q = quoteSelection(s);
  const blocked = downgradeReason(d, s, now);
  const credit = blocked ? 0 : Math.min(upgradeCredit(d, now), q.periodPrice);
  const payNow = Math.round((q.periodPrice - credit) * 100) / 100;
  return {
    ...q,
    credit,
    payNow,
    blocked:
      blocked ??
      (payNow < 1
        ? 'Your current plan already covers this. Choose a bigger plan.'
        : null),
  };
}

/** Test-server reset: no plan, nothing used, and a fresh 30-day trial with its messages. */
export function resetPlan(d: PlanFields, now = new Date()) {
  d.planTier = null;
  d.planCustomers = null;
  d.planStartedAt = null;
  d.planPeriodMonths = 1;
  d.messagesLeft = TRIAL_QUOTA;
  d.messagesUsed = 0;
  d.trialStartedAt = now;
}

/** Adds bought (or admin-given) messages to the balance; they never expire on their own. */
export function applyTopup(d: PlanFields, messages: number) {
  d.messagesLeft = (d.messagesLeft ?? 0) + messages;
}

/** Messages a plan gives: 1 per customer per month of the period. */
export const selectionMessages = (s: PlanSelection) =>
  selectionCustomers(s) * s.periodMonths;

/** Adds a plan's messages to the balance (unused ones carry over) and starts counting use afresh. */
export function grantPlanMessages(d: PlanFields, s: PlanSelection) {
  d.messagesLeft = (d.messagesLeft ?? 0) + selectionMessages(s);
  d.messagesUsed = 0;
}

/**
 * Turn on a paid selection. The new period always starts on the payment day, so the renewal
 * date is simply purchase date + 1 month (or + 1 year). Unused days of an older plan are not
 * carried over (product decision: a predictable renewal date).
 */
export function applySelection(
  d: PlanFields,
  s: PlanSelection,
  now = new Date(),
) {
  const start = now;
  // The upgrade credit already paid back the old plan's unused share, so its messages go too.
  d.messagesLeft = Math.max(
    0,
    (d.messagesLeft ?? 0) - unusedPlanMessages(d, now),
  );
  d.planTier = s.tier;
  d.planCustomers = selectionCustomers(s);
  d.planPeriodMonths = s.periodMonths;
  d.planStartedAt = start;
  grantPlanMessages(d, s);
}

/** Hex HMAC-SHA256 of `payload` with `secret`, compared in constant time. */
export function hmacValid(
  payload: string | Buffer,
  signature: string,
  secret: string,
) {
  const expected = Buffer.from(
    createHmac('sha256', secret).update(payload).digest('hex'),
  );
  const got = Buffer.from(signature);
  return expected.length === got.length && timingSafeEqual(expected, got);
}

/** Razorpay checkout signature: HMAC of "order_id|payment_id" with the key secret. */
export const signatureValid = (
  orderId: string,
  paymentId: string,
  signature: string,
  secret: string,
) => hmacValid(`${orderId}|${paymentId}`, signature, secret);

/** Customers a selection allows. */
export const selectionCustomers = (s: PlanSelection) =>
  isFixedTier(s.tier) ? PLAN_TIERS[s.tier].customers : s.customers!;
