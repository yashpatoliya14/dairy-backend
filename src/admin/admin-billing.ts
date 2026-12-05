// Pure helpers for payment history and admin revenue: easy to test, no database.
import {
  MSG_COST,
  PLAN_TIERS,
  isFixedTier,
  planSummary,
  type PlanFields,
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

/** Display name for a tier: "Starter", "Standard" or "Custom". */
const tierName = (tier?: string) =>
  tier && isFixedTier(tier) ? tier[0].toUpperCase() + tier.slice(1) : 'Custom';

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
  const customers = isFixedTier(tier)
    ? PLAN_TIERS[tier].customers
    : Number(sel?.customers ?? 0);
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
    tier: isFixedTier(tier) ? tier : 'custom',
    periodMonths: months,
    customers,
    label: `${tierName(sel?.tier)} · ${months === 12 ? 'Yearly' : 'Monthly'} · ${customers} customers`,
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

/**
 * Plan counts and WhatsApp usage across all dairies.
 * shortcut: "this month" counts messages used since each dairy's last plan purchase, not the calendar
 * month; count from message_logs once every message type is logged there.
 */
export function summarizeDairies(dairies: PlanFields[], now = new Date()) {
  let paying = 0,
    trial = 0,
    expired = 0,
    expiringSoon = 0,
    messages = 0;
  const week = 7 * 86_400_000;
  for (const d of dairies) {
    const p = planSummary(d, now);
    messages += p.used;
    if (p.status === 'active') {
      paying++;
      if (p.renewsAt && new Date(p.renewsAt).getTime() - now.getTime() <= week)
        expiringSoon++;
    } else if (p.status === 'trial') trial++;
    else expired++;
  }
  const cost = Math.round(messages * MSG_COST * 100) / 100;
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
