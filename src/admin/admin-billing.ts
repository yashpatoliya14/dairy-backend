// Pure helpers for payment history and admin revenue: easy to test, no database.
import {
  DEFAULT_CATALOG,
  PLAN_TIER_ORDER,
  currentPlanCatalog,
  isFixedTier,
  planSummary,
  quotaMonthOf,
  readTerms,
  type PlanCatalog,
  type PlanFields,
  type PlanTier,
} from '../distributors/plan.js';
import type { PlanPayment } from '../entities/plan-payment.entity.js';

/** The fields of a PlanPayment these helpers read (amount in paise; createdAt is always set once saved). */
export type PaymentRow = Pick<
  PlanPayment,
  | 'orderId'
  | 'amount'
  | 'selection'
  | 'status'
  | 'paymentId'
  | 'paidAt'
  | 'createdAt'
>;

/** An order never paid within this time was abandoned or failed at checkout. */
export const ABANDON_AFTER_MS = 30 * 60_000;

export type PaymentStatus = 'paid' | 'pending' | 'failed';

/** Paid, failed or pending status of a plan order. */
export function paymentStatus(
  row: Pick<PaymentRow, 'status' | 'createdAt'>,
  now = new Date(),
): PaymentStatus {
  if (row.status === 'paid') return 'paid';
  return now.getTime() - row.createdAt!.getTime() > ABANDON_AFTER_MS
    ? 'failed'
    : 'pending';
}

/** What a payment bought, in words and fields the app and admin panel show. */
export function describePayment(row: PaymentRow, now = new Date()) {
  const sel = row.selection;
  const amount = row.amount / 100;
  const status = paymentStatus(row, now);
  const base = {
    orderId: row.orderId,
    paymentId: row.paymentId ?? null,
    status,
    amount,
    createdAt: row.createdAt!.toISOString(),
    paidAt: row.paidAt ? row.paidAt.toISOString() : null,
  };
  if (sel?.topup) {
    return {
      ...base,
      type: 'topup' as const,
      messages: Number(sel.topup),
      label: `${sel.topup} extra messages`,
      renewsAt: null,
    };
  }
  const months = Number(sel?.periodMonths ?? 1);
  const tier: string | undefined = sel?.tier;
  // Orders keep the terms they were sold with; older orders were sold at the launch catalog.
  const terms = readTerms(sel?.terms);
  const launch = isFixedTier(tier)
    ? DEFAULT_CATALOG.plans[tier]
    : DEFAULT_CATALOG.plans.custom;
  const customers =
    terms?.customers ??
    (isFixedTier(tier)
      ? DEFAULT_CATALOG.plans[tier].customers
      : Number(sel?.customers ?? 0));
  // A paid plan runs from its payment day (applySelection), so this is the renewal it gave.
  let renewsAt: string | null = null;
  if (status === 'paid' && row.paidAt) {
    const r = new Date(row.paidAt);
    r.setMonth(r.getMonth() + months);
    renewsAt = r.toISOString();
  }
  return {
    ...base,
    type: 'plan' as const,
    tier: (isFixedTier(tier) ? tier : 'custom') as PlanTier,
    periodMonths: months,
    customers,
    label: `${terms?.name || launch.name} · ${months === 12 ? 'Yearly' : 'Monthly'} · ${customers} customers`,
    renewsAt,
  };
}

/** Revenue from paid orders: totals, split, and a per-month series (YYYY-MM, IST). */
export function summarizeRevenue(rows: PaymentRow[]) {
  const paid = rows.filter((r) => r.status === 'paid');
  const byMonth = new Map<string, number>();
  let plans = 0,
    topups = 0,
    monthly = 0,
    yearly = 0;
  for (const r of paid) {
    const d = describePayment(r);
    if (d.type === 'topup') topups += d.amount;
    else {
      plans += d.amount;
      if (d.periodMonths === 12) yearly += d.amount;
      else monthly += d.amount;
    }
    const at = new Date((r.paidAt ?? r.createdAt!).getTime() + 330 * 60_000)
      .toISOString()
      .slice(0, 7);
    byMonth.set(at, (byMonth.get(at) ?? 0) + d.amount);
  }
  const round = (n: number) => Math.round(n * 100) / 100;
  return {
    total: round(plans + topups),
    plans: round(plans),
    topups: round(topups),
    monthlyPlans: round(monthly),
    yearlyPlans: round(yearly),
    payments: paid.length,
    byMonth: [...byMonth.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([month, amount]) => ({ month, amount: round(amount) })),
  };
}

/** Plan counts, and WhatsApp messages sent this month (IST) across all dairies with what they cost us. */
export function summarizeDairies(
  dairies: PlanFields[],
  now = new Date(),
  cat: PlanCatalog = currentPlanCatalog(),
) {
  let paying = 0,
    trial = 0,
    expired = 0,
    expiringSoon = 0,
    messages = 0;
  const week = 7 * 86_400_000;
  const month = quotaMonthOf(now);
  for (const d of dairies) {
    const p = planSummary(d, now, cat);
    // Sent this month (IST); messagesUsed only counts since each dairy's last purchase.
    if (d.sentMonth === month) messages += d.sentMonthCount ?? 0;
    if (p.status === 'active') {
      paying++;
      if (p.renewsAt && new Date(p.renewsAt).getTime() - now.getTime() <= week)
        expiringSoon++;
    } else if (p.status === 'trial') trial++;
    else expired++;
  }
  const cost = Math.round(messages * cat.costs.whatsappCost * 100) / 100;
  return {
    dairies: dairies.length,
    paying,
    trial,
    expired,
    expiringSoon,
    messagesThisMonth: messages,
    whatsappCostThisMonth: cost,
  };
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * For the admin Plans page: dairies on each plan now (monthly / yearly) and lapsed, purchases and
 * revenue per plan, free trials, and extra-message sales (all time and this month, IST).
 */
export function planStats(
  dairies: PlanFields[],
  rows: PaymentRow[],
  now = new Date(),
  cat: PlanCatalog = currentPlanCatalog(),
) {
  const month = quotaMonthOf(now);
  const blank = () => ({
    active: 0,
    monthly: 0,
    yearly: 0,
    lapsed: 0,
    purchases: 0,
    revenue: 0,
    revenueThisMonth: 0,
  });
  const tiers = Object.fromEntries(
    PLAN_TIER_ORDER.map((t) => [t, blank()]),
  ) as Record<PlanTier, ReturnType<typeof blank>>;
  let trial = 0;
  for (const d of dairies) {
    const p = planSummary(d, now, cat);
    if (p.status === 'trial') trial++;
    else if (p.tier && p.status === 'active') {
      tiers[p.tier].active++;
      tiers[p.tier][p.periodMonths === 12 ? 'yearly' : 'monthly']++;
    } else if (p.tier) tiers[p.tier].lapsed++;
  }
  const topup = {
    purchases: 0,
    messages: 0,
    revenue: 0,
    purchasesThisMonth: 0,
    messagesThisMonth: 0,
    revenueThisMonth: 0,
  };
  for (const r of rows) {
    if (r.status !== 'paid') continue;
    const p = describePayment(r, now);
    const thisMonth = quotaMonthOf(r.paidAt ?? r.createdAt!) === month;
    if (p.type === 'topup') {
      topup.purchases++;
      topup.messages += p.messages;
      topup.revenue += p.amount;
      if (thisMonth) {
        topup.purchasesThisMonth++;
        topup.messagesThisMonth += p.messages;
        topup.revenueThisMonth += p.amount;
      }
    } else {
      const t = tiers[p.tier];
      t.purchases++;
      t.revenue += p.amount;
      if (thisMonth) t.revenueThisMonth += p.amount;
    }
  }
  for (const t of Object.values(tiers)) {
    t.revenue = round2(t.revenue);
    t.revenueThisMonth = round2(t.revenueThisMonth);
  }
  topup.revenue = round2(topup.revenue);
  topup.revenueThisMonth = round2(topup.revenueThisMonth);
  return { tiers, trial, topup, month };
}
