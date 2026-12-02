// Subscription plan rules: pricing, message quota and free trial. Pure so it is easy to test.

// Admin types any customer count; pricing scales per customer from the per-100 rates.
export const PLAN_MAX_CUSTOMERS = 100_000;
// Plans a dairy buys in the app: Custom is for more customers than Standard's 300.
export const CUSTOM_MIN_CUSTOMERS = 301;
export const isPlanCustomers = (n: unknown): n is number =>
  Number.isInteger(n) && (n as number) >= 1 && (n as number) <= PLAN_MAX_CUSTOMERS;
export const TRIAL_DAYS = 30;
export const TRIAL_QUOTA = 300;
// Accounts that existed before plans launched get their 30 free days from launch, not signup.
export const PLAN_LAUNCH = new Date('2026-11-29T00:00:00+05:30');
export const MSG_COST = 0.15; // ₹ per WhatsApp utility message
export const QR_MSG_COST = 0.75; // ₹ per month-end statement with QR photo

// Per 100 customers per month. Monthly is compulsory; the rest are add-ons.
export const PLAN_RATES = {
  monthly: { price: 99, messages: 100 },
  biweekly: { price: 39, messages: 100 }, // +1 bill on the 15th
  weekly: { price: 99, messages: 300 }, // +3 bills (7th, 14th, 21st)
  daily: { price: 899, messages: 3000 }, // +30 daily entries
  qr: { price: 100, messages: 0 }, // ₹1/customer: month-end statement becomes a QR photo
} as const;

// Billing period in months -> discount on the monthly price. Quota is always per month.
export const PLAN_PERIODS: Record<number, { label: string; discount: number }> = {
  1: { label: 'Monthly', discount: 0 },
  3: { label: 'Quarterly', discount: 0.05 },
  6: { label: '6 months', discount: 0.1 },
  12: { label: 'Yearly', discount: 2 / 12 }, // 2 months free
};

// Fixed plans a dairy buys in the app; 'custom' uses PLAN_RATES/PLAN_PERIODS above.
// Prices are per month; yearly billing takes the discount off 12 months.
export const PLAN_TIERS = {
  // Yearly Starter is exactly ₹135/month (₹1620/year).
  starter: { customers: 150, price: 149, weeklyPrice: null, yearlyDiscount: 1 - 135 / 149, bills: false },
  standard: { customers: 300, price: 299, weeklyPrice: 399, yearlyDiscount: 0.15, bills: true },
} as const;
export type FixedTier = keyof typeof PLAN_TIERS;
export type PlanTier = FixedTier | 'custom';
export const isFixedTier = (t: unknown): t is FixedTier => t === 'starter' || t === 'standard';
export const TIER_PERIODS = [1, 12];

export type PlanFeature = keyof typeof PLAN_RATES;
export type MessageKind = 'daily' | 'weekly' | 'biweekly' | 'bill';

export interface PlanFields {
  planTier?: string | null;
  planCustomers?: number | null;
  planDaily?: boolean;
  planWeekly?: boolean;
  planBiweekly?: boolean;
  planQr?: boolean;
  planPeriodMonths?: number;
  planStartedAt?: Date | string | null;
  createdAt?: Date | string | null;
  quotaMonth?: string | null;
  quotaUsed?: number;
}

/** Quota month in IST, e.g. "2026-11". */
/** Today's date (YYYY-MM-DD) in India time. */
export function istDayOf(now: Date) {
  return new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);
}

export function quotaMonthOf(now: Date) {
  return new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 7);
}

/** Price, quota, WhatsApp cost and margin for a paid plan (per month, and for the billing period). */
export function planPrice(
  customers: number,
  f: Pick<PlanFields, 'planDaily' | 'planWeekly' | 'planBiweekly' | 'planQr'>,
  months = 1,
) {
  const discount = PLAN_PERIODS[months]?.discount ?? 0;
  const blocks = customers / 100;
  const picked: PlanFeature[] = ['monthly'];
  if (f.planBiweekly) picked.push('biweekly');
  if (f.planWeekly) picked.push('weekly');
  if (f.planDaily) picked.push('daily');
  if (f.planQr) picked.push('qr');

  const price = picked.reduce((s, k) => s + PLAN_RATES[k].price, 0) * blocks;
  // Round up so a 150-customer plan never gets a fractional message.
  const quota = Math.ceil(picked.reduce((s, k) => s + PLAN_RATES[k].messages, 0) * blocks);
  // QR replaces the text month-end statement, so it costs the difference per customer.
  const cost = quota * MSG_COST + (f.planQr ? customers * (QR_MSG_COST - MSG_COST) : 0);
  return priced(price, quota, cost, months, discount);
}

/** Price of a fixed plan. Weekly bills only exist on plans that send bills. */
export function tierPrice(tier: FixedTier, weekly: boolean, months: number) {
  const t = PLAN_TIERS[tier];
  const wk = t.bills && weekly && t.weeklyPrice !== null;
  const price = wk ? t.weeklyPrice! : t.price;
  const quota = t.bills ? t.customers * (wk ? 4 : 1) : 0; // monthly bill + 3 weekly bills
  return priced(price, quota, quota * MSG_COST, months, months === 12 ? t.yearlyDiscount : 0);
}

function priced(price: number, quota: number, cost: number, months: number, discount: number) {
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
  const created = signup < PLAN_LAUNCH ? PLAN_LAUNCH : signup;
  const trialEndsAt = new Date(created.getTime() + TRIAL_DAYS * 86_400_000);
  const tier = isFixedTier(d.planTier) ? PLAN_TIERS[d.planTier] : null;
  const hasPlan = !!tier || isPlanCustomers(d.planCustomers);
  const months = PLAN_PERIODS[d.planPeriodMonths ?? 1] ? (d.planPeriodMonths ?? 1) : 1;
  const started = d.planStartedAt ? new Date(d.planStartedAt) : null;
  // planStartedAt anchors the paid period; it can be in the future when unused days were carried over.
  const renewsAt = hasPlan && started ? new Date(started) : null;
  renewsAt?.setMonth(renewsAt.getMonth() + months);
  // A plan with no start date (old admin-set plans) never lapses on its own.
  const paid = hasPlan && !(renewsAt && now >= renewsAt);
  const status = paid ? 'active' : !hasPlan && now < trialEndsAt ? 'trial' : 'expired';
  const month = quotaMonthOf(now);
  const used = d.quotaMonth === month ? (d.quotaUsed ?? 0) : 0;
  // Priced even when lapsed, so the app can show the renewal price.
  const pricing = tier
    ? tierPrice(d.planTier as FixedTier, !!d.planWeekly, months)
    : hasPlan
      ? planPrice(d.planCustomers!, d, months)
      : null;
  const all = status === 'trial';

  return {
    status,
    tier: tier ? (d.planTier as FixedTier) : hasPlan ? ('custom' as const) : null,
    customers: tier ? tier.customers : hasPlan ? d.planCustomers! : null,
    features: tier && paid
      ? { monthly: tier.bills, biweekly: false, weekly: tier.bills && !!d.planWeekly, daily: false, qr: false }
      : {
          monthly: status !== 'expired',
          biweekly: all || (paid && !!d.planBiweekly),
          weekly: all || (paid && !!d.planWeekly),
          daily: all || (paid && !!d.planDaily),
          qr: all || (paid && !!d.planQr),
        },
    quota: paid ? pricing!.quota : all ? TRIAL_QUOTA : 0,
    used,
    month,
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
  if (plan.status === 'active' && plan.quota === 0)
    return 'Automatic WhatsApp messages are not in your plan. Upgrade your plan to send them.';
  if (kind === 'daily' && !plan.features.daily)
    return 'Daily WhatsApp messages are not in your plan. Contact us to upgrade your plan.';
  if ((kind === 'weekly' || kind === 'biweekly') && !plan.features[kind])
    return `${kind === 'weekly' ? 'Weekly' : 'Bi-weekly'} WhatsApp bills are not in your plan. Upgrade your plan to send them.`;
  if (plan.used + count > plan.quota)
    return `Monthly WhatsApp quota reached (${plan.used}/${plan.quota} used). Contact us to upgrade your plan.`;
  return null;
}
