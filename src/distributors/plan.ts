// Subscription plan rules: pricing, message quota and free trial. Pure so it is easy to test.

export const PLAN_SLABS = [100, 200, 300, 400, 500, 600, 700, 800, 900];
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

export type PlanFeature = keyof typeof PLAN_RATES;
export type MessageKind = 'daily' | 'bill';

export interface PlanFields {
  planCustomers?: number | null;
  planDaily?: boolean;
  planWeekly?: boolean;
  planBiweekly?: boolean;
  planQr?: boolean;
  createdAt?: Date | string | null;
  quotaMonth?: string | null;
  quotaUsed?: number;
}

/** Quota month in IST, e.g. "2026-11". */
export function quotaMonthOf(now: Date) {
  return new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 7);
}

/** Price, quota, WhatsApp cost and margin for a paid plan. */
export function planPrice(
  customers: number,
  f: Pick<PlanFields, 'planDaily' | 'planWeekly' | 'planBiweekly' | 'planQr'>,
) {
  const blocks = customers / 100;
  const picked: PlanFeature[] = ['monthly'];
  if (f.planBiweekly) picked.push('biweekly');
  if (f.planWeekly) picked.push('weekly');
  if (f.planDaily) picked.push('daily');
  if (f.planQr) picked.push('qr');

  const price = picked.reduce((s, k) => s + PLAN_RATES[k].price, 0) * blocks;
  const quota = picked.reduce((s, k) => s + PLAN_RATES[k].messages, 0) * blocks;
  // QR replaces the text month-end statement, so it costs the difference per customer.
  const cost = quota * MSG_COST + (f.planQr ? customers * (QR_MSG_COST - MSG_COST) : 0);
  const round = (n: number) => Math.round(n * 100) / 100;
  return {
    price: round(price),
    quota,
    whatsappCost: round(cost),
    margin: round(price - cost),
    marginPercent: price ? Math.round(((price - cost) / price) * 100) : 0,
  };
}

/** What the distributor is allowed to do right now. */
export function planSummary(d: PlanFields, now = new Date()) {
  const signup = d.createdAt ? new Date(d.createdAt) : now;
  const created = signup < PLAN_LAUNCH ? PLAN_LAUNCH : signup;
  const trialEndsAt = new Date(created.getTime() + TRIAL_DAYS * 86_400_000);
  const paid = !!d.planCustomers && PLAN_SLABS.includes(d.planCustomers);
  const status = paid ? 'active' : now < trialEndsAt ? 'trial' : 'expired';
  const month = quotaMonthOf(now);
  const used = d.quotaMonth === month ? (d.quotaUsed ?? 0) : 0;
  const pricing = paid ? planPrice(d.planCustomers!, d) : null;
  const all = status === 'trial';

  return {
    status,
    customers: paid ? d.planCustomers! : null,
    features: {
      monthly: status !== 'expired',
      biweekly: all || (paid && !!d.planBiweekly),
      weekly: all || (paid && !!d.planWeekly),
      daily: all || (paid && !!d.planDaily),
      qr: all || (paid && !!d.planQr),
    },
    quota: pricing?.quota ?? (all ? TRIAL_QUOTA : 0),
    used,
    month,
    trialEndsAt: trialEndsAt.toISOString(),
    price: pricing?.price ?? 0,
    whatsappCost: pricing?.whatsappCost ?? 0,
    margin: pricing?.margin ?? 0,
    marginPercent: pricing?.marginPercent ?? 0,
  };
}

/** Throws-free check: returns a user-facing reason when the send is not allowed. */
export function planBlockReason(
  plan: ReturnType<typeof planSummary>,
  kind: MessageKind,
  count: number,
): string | null {
  if (plan.status === 'expired')
    return 'Your 30-day free trial has ended. Contact us to choose a plan and keep sending WhatsApp messages.';
  if (kind === 'daily' && !plan.features.daily)
    return 'Daily WhatsApp messages are not in your plan. Contact us to upgrade your plan.';
  if (plan.used + count > plan.quota)
    return `Monthly WhatsApp quota reached (${plan.used}/${plan.quota} used). Contact us to upgrade your plan.`;
  return null;
}
