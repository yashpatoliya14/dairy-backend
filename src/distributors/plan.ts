// Subscription plan rules: pricing, message balance and free trial. Pure so it is easy to test.
//
// Prices and limits come from the plan catalog that admins edit in the admin panel (table
// plan_catalog, loaded by PlanCatalogService); DEFAULT_CATALOG is the launch catalog. A plan keeps
// the terms it was bought with (DistributorPlan.planTerms), so an edit applies to new purchases and
// renewals, never to a running plan.

// Admin types any customer count for a dairy's plan.
export const PLAN_MAX_CUSTOMERS = 100_000;
/** True for a whole, positive customer count within the plan limit. */
export const isPlanCustomers = (n: unknown): n is number =>
  Number.isInteger(n) &&
  (n as number) >= 1 &&
  (n as number) <= PLAN_MAX_CUSTOMERS;
// Accounts that existed before plans launched get their free days from launch, not signup.
export const PLAN_LAUNCH = new Date('2026-11-29T00:00:00+05:30');
export const TOPUP_MAX = 100_000; // most extra messages in one purchase

export type FixedTier = 'starter' | 'standard';
export type PlanTier = FixedTier | 'custom';
export const PLAN_TIER_ORDER: readonly PlanTier[] = [
  'starter',
  'standard',
  'custom',
];
/** True for the fixed-price tiers (Starter, Standard). */
export const isFixedTier = (t: unknown): t is FixedTier =>
  t === 'starter' || t === 'standard';
/** True for starter, standard or custom. */
export const isPlanTier = (t: unknown): t is PlanTier =>
  t === 'custom' || isFixedTier(t);
export const TIER_PERIODS = [1, 12];
// Billing periods; the yearly discount is in the catalog.
export const PLAN_PERIODS: Record<number, { label: string }> = {
  1: { label: 'Monthly' },
  12: { label: 'Yearly' },
};

/** Starter / Standard: a fixed price for a number of customers and messages a month. */
export interface FixedPlan {
  name: string;
  /** On sale in the app. An inactive plan cannot be bought or renewed; running plans keep it. */
  active: boolean;
  price: number; // ₹ per month
  customers: number;
  messages: number; // WhatsApp messages per month of the period
  popular: boolean; // "Most popular" badge in the app
}

/** Custom: ₹ per customer per month less a discount (300 customers -> ₹299). */
export interface CustomPlan {
  name: string;
  active: boolean;
  pricePerCustomer: number;
  discount: number; // ₹ off the monthly total, so prices end in 99
  minCustomers: number;
  step: number; // 300, 400, 500...
  maxCustomers: number; // largest size the app offers
  messagesPerCustomer: number; // per month
}

export interface PlanCatalog {
  plans: { starter: FixedPlan; standard: FixedPlan; custom: CustomPlan };
  yearly: { active: boolean; discountPercent: number };
  /** Extra WhatsApp messages, added to the balance. */
  topup: { active: boolean; pricePerMessage: number; packs: number[] };
  /** Free trial for new dairies, from signup (or from launch for older accounts). */
  trial: { days: number; customers: number; messages: number };
  /** What WhatsApp charges us per message; only for margins in the admin panel. */
  costs: { whatsappCost: number };
}

/** Freezes nested objects too, so the launch catalog can never be changed by accident. */
function deepFreeze<T>(o: T): T {
  if (o && typeof o === 'object') {
    for (const v of Object.values(o)) deepFreeze(v);
    Object.freeze(o);
  }
  return o;
}

export const DEFAULT_CATALOG: PlanCatalog = deepFreeze({
  plans: {
    starter: {
      name: 'Starter',
      active: true,
      price: 99,
      customers: 100,
      messages: 100,
      popular: false,
    },
    standard: {
      name: 'Standard',
      active: true,
      price: 199,
      customers: 200,
      messages: 200,
      popular: true,
    },
    custom: {
      name: 'Custom',
      active: true,
      pricePerCustomer: 1,
      discount: 1,
      minCustomers: 300,
      step: 100,
      maxCustomers: 5000,
      messagesPerCustomer: 1,
    },
  },
  yearly: { active: true, discountPercent: 10 },
  topup: { active: true, pricePerMessage: 0.25, packs: [100, 500, 1000, 2000] },
  trial: { days: 30, customers: 100, messages: 100 },
  costs: { whatsappCost: 0.15 },
});

let current: PlanCatalog = DEFAULT_CATALOG;
/** The catalog in force: loaded from the database at start and replaced after every admin edit. */
export const currentPlanCatalog = () => current;
/** Replaces the catalog in force (PlanCatalogService, tests). */
export function setPlanCatalog(c: PlanCatalog) {
  current = c;
}

/** What a dairy's plan gives and costs, fixed when it is bought or set by an admin. */
export interface PlanTerms {
  name: string;
  customers: number;
  messages: number; // WhatsApp messages per month of the period
  listPrice: number; // ₹ per month before the yearly discount
  periodPrice: number; // ₹ for the whole period, after the yearly discount
}

/** Stored terms (jsonb, maybe as text), or null when missing or malformed. */
export function readTerms(raw: unknown): PlanTerms | null {
  let t = raw;
  if (typeof t === 'string') {
    try {
      t = JSON.parse(t);
    } catch {
      return null;
    }
  }
  if (!t || typeof t !== 'object') return null;
  const o = t as Record<string, unknown>;
  const num = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
  if (![o.customers, o.messages, o.listPrice, o.periodPrice].every(num))
    return null;
  return {
    name: typeof o.name === 'string' ? o.name : '',
    customers: o.customers as number,
    messages: o.messages as number,
    listPrice: o.listPrice as number,
    periodPrice: o.periodPrice as number,
  };
}

/** Custom monthly price in whole rupees: customers × price per customer, less the discount. */
export const customPrice = (c: CustomPlan, customers: number) =>
  Math.max(1, Math.round(customers * c.pricePerCustomer - c.discount));

/** Price of a whole period: 12 months less the yearly discount, rounded to whole rupees. */
export function periodPriceOf(
  monthly: number,
  months: number,
  cat: PlanCatalog = current,
) {
  const discount = months === 12 ? cat.yearly.discountPercent / 100 : 0;
  return Math.round(monthly * months * (1 - discount));
}

/** The catalog's terms for a plan now. `customers` is only used by Custom. */
export function termsFor(
  tier: PlanTier,
  customers: number | null | undefined,
  months: number,
  cat: PlanCatalog = current,
): PlanTerms {
  if (isFixedTier(tier)) {
    const p = cat.plans[tier];
    return {
      name: p.name,
      customers: p.customers,
      messages: p.messages,
      listPrice: p.price,
      periodPrice: periodPriceOf(p.price, months, cat),
    };
  }
  const c = cat.plans.custom;
  const n = customers ?? c.minCustomers;
  const list = customPrice(c, n);
  return {
    name: c.name,
    customers: n,
    messages: Math.round(n * c.messagesPerCustomer),
    listPrice: list,
    periodPrice: periodPriceOf(list, months, cat),
  };
}

/** Price, messages per month, WhatsApp cost and margin for a set of terms. */
export function pricedTerms(
  t: PlanTerms,
  months: number,
  cat: PlanCatalog = current,
) {
  const round = (n: number) => Math.round(n * 100) / 100;
  const monthly = t.periodPrice / months;
  const cost = t.messages * cat.costs.whatsappCost;
  return {
    listPrice: round(t.listPrice), // per month before discount
    price: round(monthly), // effective per month
    quota: t.messages,
    whatsappCost: round(cost),
    margin: round(monthly - cost),
    marginPercent: monthly ? Math.round(((monthly - cost) / monthly) * 100) : 0,
    periodMonths: months,
    periodPrice: t.periodPrice,
    periodSavings: round(t.listPrice * months - t.periodPrice),
    periodMargin: round(t.periodPrice - cost * months),
  };
}

/** Price, messages, WhatsApp cost and margin for a Custom plan of `customers`. */
export function planPrice(
  customers: number,
  months = 1,
  cat: PlanCatalog = current,
) {
  return pricedTerms(termsFor('custom', customers, months, cat), months, cat);
}

/** Price of a fixed plan (Starter / Standard). */
export function tierPrice(
  tier: FixedTier,
  months: number,
  cat: PlanCatalog = current,
) {
  return pricedTerms(termsFor(tier, null, months, cat), months, cat);
}

/** Price of [messages] extra messages. */
export const topupPrice = (messages: number, cat: PlanCatalog = current) =>
  Math.round(messages * cat.topup.pricePerMessage * 100) / 100;

/** Smallest top-up a dairy can buy: the smallest pack. */
export const topupMin = (cat: PlanCatalog = current) =>
  Math.min(...cat.topup.packs);

export type MessageKind = 'daily' | 'weekly' | 'biweekly' | 'bill';

/** The DistributorPlan fields the plan rules read and write. */
export interface PlanFields {
  planTier?: string | null;
  planCustomers?: number | null;
  /** Terms the running plan was bought or set with; null on plans from before terms were kept. */
  planTerms?: PlanTerms | string | null;
  planPeriodMonths?: number;
  planStartedAt?: Date | string | null;
  createdAt?: Date | string | null;
  /** Start of the free trial; falls back to createdAt. */
  trialStartedAt?: Date | string | null;
  /** Messages the distributor can still send. */
  messagesLeft?: number;
  /** Messages sent since the last plan purchase. */
  messagesUsed?: number;
  /** Month (YYYY-MM, IST) that sentMonthCount counts sent messages for. */
  sentMonth?: string | null;
  sentMonthCount?: number;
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

/** The plan's tier: a fixed tier, 'custom' for any other plan with customers, or null. */
export function tierOf(
  d: Pick<PlanFields, 'planTier' | 'planCustomers'>,
): PlanTier | null {
  if (isFixedTier(d.planTier)) return d.planTier;
  return isPlanCustomers(d.planCustomers) ? 'custom' : null;
}

/** What the distributor is allowed to do right now. */
export function planSummary(
  d: PlanFields,
  now = new Date(),
  cat: PlanCatalog = current,
) {
  const signup = d.createdAt ? new Date(d.createdAt) : now;
  const created = d.trialStartedAt
    ? new Date(d.trialStartedAt)
    : signup < PLAN_LAUNCH
      ? PLAN_LAUNCH
      : signup;
  const trialEndsAt = new Date(created.getTime() + cat.trial.days * 86_400_000);
  const tier = tierOf(d);
  const hasPlan = tier !== null;
  const months = d.planPeriodMonths === 12 ? 12 : 1;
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
  // A running plan keeps what it was bought with; a lapsed one is priced for renewing now.
  const terms = tier
    ? ((paid ? readTerms(d.planTerms) : null) ??
      termsFor(tier, d.planCustomers, months, cat))
    : null;
  const pricing = terms ? pricedTerms(terms, months, cat) : null;
  const lapsed = status === 'expired';
  const trial = status === 'trial';

  return {
    status,
    tier,
    name: terms?.name ?? null,
    customers: terms ? terms.customers : trial ? cat.trial.customers : null,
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
    // Messages a month the plan (or trial) gives, for "200 messages / month".
    planMessages: paid ? terms!.messages : trial ? cat.trial.messages : 0,
    trialEndsAt: trialEndsAt.toISOString(),
    trialDays: cat.trial.days,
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
      : 'Your free trial has ended. Choose a plan in Settings to keep sending WhatsApp messages.';
  if (count > plan.left)
    return `Your WhatsApp messages are used up (${plan.left} left, ${count} needed). Buy extra messages in Settings > Choose a plan.`;
  return null;
}
