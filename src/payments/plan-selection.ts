// What a dairy picks in the app, validated and priced on the server (the app's price is never trusted).
import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  PLAN_MAX_CUSTOMERS,
  type PlanCatalog,
  type PlanFields,
  type PlanTerms,
  type PlanTier,
  TIER_PERIODS,
  TOPUP_MAX,
  currentPlanCatalog,
  isFixedTier,
  isPlanTier,
  planSummary,
  pricedTerms,
  readTerms,
  termsFor,
  topupMin,
  topupPrice,
} from '../distributors/plan.js';

export interface PlanSelection {
  tier: PlanTier;
  periodMonths: number;
  customers: number | null; // custom only: 300, 400, 500...
  /** Terms quoted when the order was made; the plan is turned on with these once paid. */
  terms?: PlanTerms;
}

/**
 * Returns the selection, or a user-facing error message. Only plans the catalog has on sale can
 * be bought; a dairy can always renew the Custom size it has now, even outside the catalog range.
 */
export function parseSelection(
  b: any,
  cat: PlanCatalog = currentPlanCatalog(),
  now?: Pick<PlanFields, 'planTier' | 'planCustomers'>,
): PlanSelection | string {
  const tier = b?.tier;
  const periodMonths = Number(b?.periodMonths ?? 1);
  if (!isPlanTier(tier)) return 'tier must be starter, standard or custom';
  if (!TIER_PERIODS.includes(periodMonths))
    return 'periodMonths must be 1 or 12';
  const plan = cat.plans[tier];
  if (!plan.active)
    return `The ${plan.name} plan is not offered any more. Please choose another plan.`;
  if (periodMonths === 12 && !cat.yearly.active)
    return 'Yearly plans are not offered right now. Please choose monthly.';
  if (isFixedTier(tier)) return { tier, periodMonths, customers: null };
  const c = cat.plans.custom;
  const n = b?.customers;
  const renewal =
    now?.planTier === 'custom' &&
    now.planCustomers === n &&
    Number.isInteger(n) &&
    n <= PLAN_MAX_CUSTOMERS;
  if (renewal) return { tier, periodMonths, customers: n };
  if (
    !Number.isInteger(n) ||
    n < c.minCustomers ||
    (n - c.minCustomers) % c.step !== 0
  )
    return `Custom plans are for ${c.minCustomers}, ${c.minCustomers + c.step}, ${c.minCustomers + 2 * c.step}... customers (steps of ${c.step}).`;
  if (n > c.maxCustomers)
    return `Custom plans go up to ${c.maxCustomers} customers. Please contact us for a bigger plan.`;
  return { tier, periodMonths, customers: n };
}

/** Extra messages (they never expire): a whole number of messages, at least the smallest pack. */
export function parseTopup(
  b: any,
  cat: PlanCatalog = currentPlanCatalog(),
): number | string {
  if (!cat.topup.active) return 'Extra messages are not available right now.';
  const n = b?.messages;
  const min = topupMin(cat);
  if (!Number.isInteger(n) || n < min || n > TOPUP_MAX)
    return `messages must be a whole number from ${min} to ${TOPUP_MAX}`;
  return n;
}

/** Price of a message top-up. */
export const quoteTopup = (
  messages: number,
  cat: PlanCatalog = currentPlanCatalog(),
) => ({
  messages,
  price: topupPrice(messages, cat),
});

/** The terms stored with a selection, or the catalog's terms for it now. */
export const selectionTerms = (
  s: PlanSelection,
  cat: PlanCatalog = currentPlanCatalog(),
) => readTerms(s.terms) ?? termsFor(s.tier, s.customers, s.periodMonths, cat);

/** Price of a plan selection. */
export function quoteSelection(
  s: PlanSelection,
  cat: PlanCatalog = currentPlanCatalog(),
) {
  return pricedTerms(selectionTerms(s, cat), s.periodMonths, cat);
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

/**
 * Paid periods of the active plan still left, as a share of one period: 0..1 normally, above 1
 * when a renewal was bought early (its period starts after the current one), so the credit
 * counts every paid day still to come. 0 when there is no such plan.
 */
function periodShareLeft(d: PlanFields, now: Date): number {
  const cur = planSummary(d, now);
  if (cur.status !== 'active' || !cur.renewsAt || !d.planStartedAt) return 0;
  const start = new Date(d.planStartedAt).getTime();
  const end = new Date(cur.renewsAt).getTime();
  const left = end - now.getTime();
  if (left <= 0 || end <= start) return 0;
  return left / (end - start);
}

/**
 * True when `s` is the plan the dairy has now and it is still running: the same tier and
 * period (and, for Custom, the same customers). Buying it is a renewal at full price that
 * starts when the current period ends, never an "upgrade" with credit.
 */
export function isRenewal(
  d: PlanFields,
  s: PlanSelection,
  now = new Date(),
): boolean {
  const cur = planSummary(d, now);
  if (cur.status !== 'active' || !cur.tier || !cur.renewsAt) return false;
  if (cur.tier !== s.tier || cur.periodMonths !== s.periodMonths) return false;
  return s.tier !== 'custom' || cur.customers === selectionCustomers(s);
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
  const monthly = readTerms(d.planTerms)?.messages ?? d.planCustomers;
  if (!share || !monthly) return 0;
  return Math.floor(monthly * (d.planPeriodMonths || 1) * share);
}

/** What `s` costs this distributor now: the price, the credit for the current plan, and what to pay. */
export function upgradeQuote(
  d: PlanFields,
  s: PlanSelection,
  now = new Date(),
  cat: PlanCatalog = currentPlanCatalog(),
) {
  const q = quoteSelection(s, cat);
  if (isRenewal(d, s, now)) {
    // Same plan again: full price, added after the current period (no credit, no "pay ₹1").
    return {
      ...q,
      credit: 0,
      payNow: q.periodPrice,
      renewal: true,
      startsAt: planSummary(d, now).renewsAt,
      blocked: q.periodPrice < 1 ? 'This plan cannot be bought online.' : null,
    };
  }
  const blocked = downgradeReason(d, s, now);
  const credit = blocked ? 0 : Math.min(upgradeCredit(d, now), q.periodPrice);
  const payNow = Math.round((q.periodPrice - credit) * 100) / 100;
  return {
    ...q,
    credit,
    payNow,
    renewal: false,
    startsAt: null as string | null,
    blocked:
      blocked ??
      (payNow < 1
        ? 'Your current plan already covers this. Choose a bigger plan.'
        : null),
  };
}

/** Test-server reset: no plan, nothing used, and a fresh free trial with its messages. */
export function resetPlan(d: PlanFields, now = new Date()) {
  d.planTier = null;
  d.planCustomers = null;
  d.planTerms = null;
  d.planStartedAt = null;
  d.planPeriodMonths = 1;
  d.messagesLeft = currentPlanCatalog().trial.messages;
  d.messagesUsed = 0;
  d.trialStartedAt = now;
}

/** Adds bought (or admin-given) messages to the balance; they never expire on their own. */
export function applyTopup(d: PlanFields, messages: number) {
  d.messagesLeft = (d.messagesLeft ?? 0) + messages;
}

/** Messages a plan gives: its messages a month times the months of the period. */
export const selectionMessages = (s: PlanSelection) =>
  selectionTerms(s).messages * s.periodMonths;

/** Adds a plan's messages to the balance (unused ones carry over) and starts counting use afresh. */
export function grantPlanMessages(d: PlanFields, s: PlanSelection) {
  d.messagesLeft = (d.messagesLeft ?? 0) + selectionMessages(s);
  d.messagesUsed = 0;
}

/**
 * Turn on a paid selection. A new or upgraded plan starts on the payment day, so the renewal
 * date is simply purchase date + 1 month (or + 1 year); the old plan's unused days were paid
 * back as credit. Renewing the same running plan adds a period after the current one instead.
 */
export function applySelection(
  d: PlanFields,
  s: PlanSelection,
  now = new Date(),
) {
  if (isRenewal(d, s, now)) {
    const renewsAt = planSummary(d, now).renewsAt!;
    const terms = selectionTerms(s);
    d.planTerms = terms;
    d.planCustomers = terms.customers;
    d.planStartedAt = new Date(renewsAt);
    grantPlanMessages(d, { ...s, terms });
    return;
  }
  const start = now;
  // The upgrade credit already paid back the old plan's unused share, so its messages go too.
  d.messagesLeft = Math.max(
    0,
    (d.messagesLeft ?? 0) - unusedPlanMessages(d, now),
  );
  const terms = selectionTerms(s);
  d.planTier = s.tier;
  d.planCustomers = terms.customers;
  d.planTerms = terms;
  d.planPeriodMonths = s.periodMonths;
  d.planStartedAt = start;
  grantPlanMessages(d, { ...s, terms });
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
export const selectionCustomers = (
  s: PlanSelection,
  cat: PlanCatalog = currentPlanCatalog(),
) => selectionTerms(s, cat).customers;
