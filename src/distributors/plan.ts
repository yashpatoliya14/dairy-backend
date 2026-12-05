// Subscription plan rules: pricing, message quota and free trial. Pure so it is easy to test.

// Admin types any customer count; pricing scales per customer from the per-100 rates.
export const PLAN_MAX_CUSTOMERS = 100_000;
/** True for a whole, positive customer count within the plan limit.
 */
export const isPlanCustomers = (n: unknown): n is number =>
  Number.isInteger(n) &&
  (n as number) >= 1 &&
  (n as number) <= PLAN_MAX_CUSTOMERS;
export const TRIAL_DAYS = 30;
// The free trial is the Starter plan for 30 days: 100 customers, 100 messages.
export const TRIAL_QUOTA = 100;
export const TRIAL_CUSTOMERS = 100;
// Accounts that existed before plans launched get their 30 free days from launch, not signup.
export const PLAN_LAUNCH = new Date('2026-11-29T00:00:00+05:30');
export const MSG_COST = 0.15; // ₹ WhatsApp charges us per utility message
export const TOPUP_PRICE = 0.25; // ₹ per extra message a dairy buys: cost 0.15 + margin 0.10
export const TOPUP_MIN = 100; // smallest top-up, in messages
export const TOPUP_MAX = 100_000;

// Every plan gives 1 WhatsApp message per customer per month of the period, added to the
// distributor's balance on purchase (yearly: 12 months' worth at once). Any kind of message
// (daily, weekly, bi-weekly, monthly) uses one. Need more? Buy extra messages (top-up) at TOPUP_PRICE.
export const PLAN_TIERS = {
  starter: { customers: 100, price: 99 },
  standard: { customers: 200, price: 199 },
} as const;
// Custom: 300, 400, 500... customers at ₹1 per customer per month, less ₹1 (300 -> ₹299).
export const CUSTOM_MIN_CUSTOMERS = 300;
export const CUSTOM_STEP = 100;
export const CUSTOM_PRICE_PER_CUSTOMER = 1;
export const CUSTOM_DISCOUNT = 1; // ₹ off the monthly total, so prices end in 99

// Billing period in months -> discount on the monthly price.
export const PLAN_PERIODS: Record<number, { label: string; discount: number }> =
  {
    1: { label: 'Monthly', discount: 0 },
    12: { label: 'Yearly', discount: 0.1 },
  };

export type FixedTier = keyof typeof PLAN_TIERS;
export type PlanTier = FixedTier | 'custom';
/** True for the fixed-price tiers (Starter, Standard).
 */
export const isFixedTier = (t: unknown): t is FixedTier =>
  t === 'starter' || t === 'standard';
export const TIER_PERIODS = [1, 12];

export type MessageKind = 'daily' | 'weekly' | 'biweekly' | 'bill';

/** The DistributorPlan fields the plan rules read and write. */
export interface PlanFields {
  planTier?: string | null;
  planCustomers?: number | null;
  planPeriodMonths?: number;
  planStartedAt?: Date | string | null;
  createdAt?: Date | string | null;
  /** Start of the free trial; falls back to createdAt. */
  trialStartedAt?: Date | string | null;
  /** Messages the distributor can still send. */
  messagesLeft?: number;
  /** Messages sent since the last plan purchase. */
  messagesUsed?: number;
}

/** Today's date (YYYY-MM-DD) in India time. */
export function istDayOf(now: Date) {
  return new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);
}

/** Month (YYYY-MM) in India time. */
export function quotaMonthOf(now: Date) {
  return new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 7);
}

/** Trial start for a plan row made now: accounts older than plans get their trial from launch. */
export const trialStartFor = (signup: Date) =>
  signup < PLAN_LAUNCH ? PLAN_LAUNCH : signup;

/** Price, quota, WhatsApp cost and margin for a Custom plan: ₹1 a customer less ₹1, 1 message each. */
export function planPrice(customers: number, months = 1) {
  const price = Math.max(
    1,
    customers * CUSTOM_PRICE_PER_CUSTOMER - CUSTOM_DISCOUNT,
  );
  return priced(price, customers, customers * MSG_COST, months);
}

/** Price of a fixed plan (Starter / Standard). */
export function tierPrice(tier: FixedTier, months: number) {
  const t = PLAN_TIERS[tier];
  return priced(t.price, t.customers, t.customers * MSG_COST, months);
}

/** Price of [messages] extra messages for this month. */
export const topupPrice = (messages: number) =>
  Math.round(messages * TOPUP_PRICE * 100) / 100;

/** Builds the price info for a plan: monthly and period price, savings and quota.
 */
function priced(price: number, quota: number, cost: number, months: number) {
  const discount = PLAN_PERIODS[months]?.discount ?? 0;
  const round = (n: number) => Math.round(n * 100) / 100;
  const periodPrice = Math.round(price * months * (1 - discount));
  const monthly = periodPrice / months;
  return {
    listPrice: round(price), // per month before discount
    price: round(monthly), // effective per month
    quota,
    whatsappCost: round(cost),
    margin: round(monthly - cost),
    marginPercent: monthly ? Math.round(((monthly - cost) / monthly) * 100) : 0,
    periodMonths: months,
    periodPrice,
    periodSavings: round(price * months - periodPrice),
    periodMargin: round(periodPrice - cost * months),
  };
}

/** What the distributor is allowed to do right now. */
export function planSummary(d: PlanFields, now = new Date()) {
  const signup = d.createdAt ? new Date(d.createdAt) : now;
  const created = d.trialStartedAt
    ? new Date(d.trialStartedAt)
    : signup < PLAN_LAUNCH
      ? PLAN_LAUNCH
      : signup;
  const trialEndsAt = new Date(created.getTime() + TRIAL_DAYS * 86_400_000);
  const tier = isFixedTier(d.planTier) ? PLAN_TIERS[d.planTier] : null;
  const hasPlan = !!tier || isPlanCustomers(d.planCustomers);
  const months = PLAN_PERIODS[d.planPeriodMonths ?? 1]
    ? (d.planPeriodMonths ?? 1)
    : 1;
  const started = d.planStartedAt ? new Date(d.planStartedAt) : null;
  // planStartedAt anchors the paid period; it can be in the future when unused days were carried over.
  const renewsAt = hasPlan && started ? new Date(started) : null;
  renewsAt?.setMonth(renewsAt.getMonth() + months);
  // A plan with no start date (old admin-set plans) never lapses on its own.
  const paid = hasPlan && !(renewsAt && now >= renewsAt);
  const status = paid
    ? 'active'
    : !hasPlan && now < trialEndsAt
      ? 'trial'
      : 'expired';
  const used = d.messagesUsed ?? 0;
  const left = d.messagesLeft ?? 0;
  // Priced even when lapsed, so the app can show the renewal price.
  const pricing = tier
    ? tierPrice(d.planTier as FixedTier, months)
    : hasPlan
      ? planPrice(d.planCustomers!, months)
      : null;
  const lapsed = status === 'expired';

  return {
    status,
    tier: tier
      ? (d.planTier as FixedTier)
      : hasPlan
        ? ('custom' as const)
        : null,
    customers: tier
      ? tier.customers
      : hasPlan
        ? d.planCustomers!
        : status === 'trial'
          ? TRIAL_CUSTOMERS
          : null,
    // No per-kind locks: any message kind can be sent while the plan or trial is on.
    features: {
      monthly: !lapsed,
      biweekly: !lapsed,
      weekly: !lapsed,
      daily: !lapsed,
      qr: !lapsed,
    },
    // Messages from the plan and top-ups: sent so far plus still left. Nothing can be sent once lapsed.
    quota: lapsed ? 0 : used + left,
    used,
    left: lapsed ? 0 : left,
    trialEndsAt: trialEndsAt.toISOString(),
    price: pricing?.price ?? 0,
    whatsappCost: pricing?.whatsappCost ?? 0,
    margin: pricing?.margin ?? 0,
    marginPercent: pricing?.marginPercent ?? 0,
    periodMonths: months,
    periodLabel: PLAN_PERIODS[months].label,
    periodPrice: pricing?.periodPrice ?? 0,
    periodSavings: pricing?.periodSavings ?? 0,
    periodMargin: pricing?.periodMargin ?? 0,
    renewsAt: renewsAt?.toISOString() ?? null,
  };
}

/** Throws-free check: returns a user-facing reason when the send is not allowed. */
export function planBlockReason(
  plan: ReturnType<typeof planSummary>,
  kind: MessageKind,
  count: number,
): string | null {
  if (plan.status === 'expired')
    return plan.tier
      ? 'Your plan has ended. Renew it in Settings > Choose a plan to keep sending WhatsApp messages.'
      : 'Your 30-day free trial has ended. Choose a plan in Settings to keep sending WhatsApp messages.';
  if (count > plan.left)
    return `Your WhatsApp messages are used up (${plan.left} left, ${count} needed). Buy extra messages in Settings > Choose a plan.`;
  return null;
}
