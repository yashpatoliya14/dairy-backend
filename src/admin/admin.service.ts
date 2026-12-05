// Admin billing reports and audited plan / message changes.
import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@mikro-orm/nestjs';
import { EntityRepository } from '@mikro-orm/postgresql';
import { Distributor } from '../entities/distributor.entity.js';
import {
  PLAN_PERIODS,
  TRIAL_QUOTA,
  isFixedTier,
  isPlanCustomers,
  planSummary,
  type PlanFields,
} from '../distributors/plan.js';
import {
  applyTopup,
  grantPlanMessages,
  selectionCustomers,
} from '../payments/plan-selection.js';
import {
  describePayment,
  summarizeDairies,
  summarizeRevenue,
  type PaymentRow,
} from './admin-billing.js';

/** What an admin can change on a dairy's plan. Every field is optional. */
export interface AdminPlanChange {
  /** starter / standard / custom; null removes the paid plan. */
  tier?: 'starter' | 'standard' | 'custom' | null;
  customers?: number; // custom only
  periodMonths?: number; // 1 or 12
  /** Plan start (renewal = start + period). Defaults to now when the tier changes. */
  startedAt?: string;
  /** Move the renewal date later by this many days (free days, compensation). */
  extendDays?: number;
  /** Start a fresh 30-day trial (removes any paid plan). */
  restartTrial?: boolean;
  note?: string;
}

export interface AdminQuotaChange {
  /** Extra messages added to the balance. */
  addMessages?: number;
  /** Give back the messages used since the last plan purchase. */
  resetUsage?: boolean;
  note?: string;
}

/** Snapshot of the plan fields, stored in the audit log before and after a change.
 */
const PLAN_FIELDS = (d: PlanFields) => ({
  planTier: d.planTier ?? null,
  planCustomers: d.planCustomers ?? null,
  planPeriodMonths: d.planPeriodMonths ?? 1,
  planStartedAt: d.planStartedAt ?? null,
  trialStartedAt: d.trialStartedAt ?? null,
  messagesLeft: d.messagesLeft ?? 0,
  messagesUsed: d.messagesUsed ?? 0,
});

/** Admin billing reports and plan changes; every change is written to admin_audit.
 */
@Injectable()
export class AdminService {
  constructor(
    @InjectRepository(Distributor)
    private readonly distributors: EntityRepository<Distributor>,
  ) {}

  /** Raw SQL connection for the reports.
   */
  private conn() {
    return this.distributors.getEntityManager().getConnection();
  }

  /** Loads a distributor with its user, or throws 404.
   */
  private async dairy(did: string) {
    const d = await this.distributors.findOne({ did }, { populate: ['user'] });
    if (!d) throw new NotFoundException(`Dairy ${did} not found`);
    return d;
  }

  /** Revenue (paid orders) in [from, to], plus plan counts and this month's WhatsApp usage. */
  async revenue(from?: string, to?: string) {
    const rows = await this.conn().execute<PaymentRow[]>(
      `SELECT order_id, did, amount, selection, status, payment_id, created_at, paid_at FROM plan_payments
       WHERE status = 'paid' AND (?::timestamptz IS NULL OR paid_at >= ?::timestamptz)
         AND (?::timestamptz IS NULL OR paid_at < ?::timestamptz)`,
      [from ?? null, from ?? null, to ?? null, to ?? null],
    );
    const dairies = await this.distributors.findAll();
    const now = new Date();
    const month = new Date(now.getTime() + 330 * 60_000)
      .toISOString()
      .slice(0, 7);
    const revenue = summarizeRevenue(rows);
    const thisMonth =
      revenue.byMonth.find((m) => m.month === month)?.amount ?? 0;
    const plans = summarizeDairies(
      dairies.map((d) => d.plan!),
      now,
    );
    return {
      revenue,
      thisMonthRevenue: thisMonth,
      ...plans,
      // Money in this month minus what WhatsApp charged for this month's messages.
      thisMonthMargin:
        Math.round((thisMonth - plans.whatsappCostThisMonth) * 100) / 100,
    };
  }

  /** Every purchase (plans and extra messages), newest first, with the dairy's name and phone. */
  async planPayments(q: {
    status?: string;
    did?: string;
    from?: string;
    to?: string;
    page?: number;
    pageSize?: number;
  }) {
    const pageSize = Math.min(Math.max(Number(q.pageSize) || 50, 1), 200);
    const page = Math.max(Number(q.page) || 1, 1);
    const rows = await this.conn().execute<PaymentRow[]>(
      `SELECT p.order_id, p.did, p.amount, p.selection, p.status, p.payment_id, p.created_at, p.paid_at,
              d.dairy_name, u.phone_number
       FROM plan_payments p JOIN distributors d ON d.did = p.did LEFT JOIN users u ON u.uid = d.uid
       WHERE (?::uuid IS NULL OR p.did = ?::uuid)
         AND (?::timestamptz IS NULL OR p.created_at >= ?::timestamptz)
         AND (?::timestamptz IS NULL OR p.created_at < ?::timestamptz)
       ORDER BY p.created_at DESC`,
      [
        q.did ?? null,
        q.did ?? null,
        q.from ?? null,
        q.from ?? null,
        q.to ?? null,
        q.to ?? null,
      ],
    );
    const now = new Date();
    const items = rows
      .map((r) => ({
        ...describePayment(r, now),
        did: r.did,
        dairyName: r.dairy_name ?? '',
        phone: r.phone_number ?? '',
      }))
      .filter((p) => !q.status || p.status === q.status);
    return {
      total: items.length,
      page,
      pageSize,
      items: items.slice((page - 1) * pageSize, page * pageSize),
    };
  }

  /** A dairy's plan, usage, purchases and the admin changes made to it. */
  async dairyPlan(did: string) {
    const d = await this.dairy(did);
    const payments = await this.planPayments({ did, pageSize: 200 });
    const audit = await this.conn().execute(
      `SELECT a.id, a.admin_uid, COALESCE(u.name, u.email) AS admin_name, a.action, a.before, a.after, a.note, a.created_at
       FROM admin_audit a LEFT JOIN users u ON u.uid = a.admin_uid
       WHERE a.did = ? ORDER BY a.created_at DESC LIMIT 100`,
      [did],
    );
    return {
      did,
      dairyName: d.dairyName,
      phone: d.user?.phoneNumber ?? null,
      email: d.user?.email ?? null,
      plan: planSummary(d.plan!),
      payments: payments.items,
      audit,
    };
  }

  /** Sets a dairy's tier, period or trial, and records it in the audit log.
   */
  async changePlan(adminUid: string, did: string, body: AdminPlanChange) {
    const d = (await this.dairy(did)).plan!;
    const before = PLAN_FIELDS(d);
    if (body.restartTrial) {
      d.planTier = null;
      d.planCustomers = null;
      d.planStartedAt = null;
      d.trialStartedAt = new Date();
      d.messagesLeft = TRIAL_QUOTA;
      d.messagesUsed = 0;
    }
    if (body.tier !== undefined) {
      if (body.tier === null) {
        d.planTier = null;
        d.planCustomers = null;
        d.planStartedAt = null;
      } else {
        if (body.tier !== 'custom' && !isFixedTier(body.tier))
          throw new BadRequestException(
            'tier must be starter, standard, custom or null',
          );
        if (body.tier === 'custom' && !isPlanCustomers(body.customers))
          throw new BadRequestException(
            'customers must be a whole number for a Custom plan',
          );
        const months = Number(body.periodMonths ?? d.planPeriodMonths ?? 1);
        if (!PLAN_PERIODS[months])
          throw new BadRequestException('periodMonths must be 1 or 12');
        const selection = {
          tier: body.tier,
          periodMonths: months,
          customers: body.customers ?? null,
        };
        d.planTier = body.tier;
        d.planCustomers = selectionCustomers(selection);
        d.planPeriodMonths = months;
        d.planStartedAt = body.startedAt
          ? new Date(body.startedAt)
          : new Date();
        grantPlanMessages(d, selection);
      }
    } else if (body.periodMonths !== undefined) {
      if (!PLAN_PERIODS[body.periodMonths])
        throw new BadRequestException('periodMonths must be 1 or 12');
      d.planPeriodMonths = body.periodMonths;
    }
    if (body.startedAt && body.tier === undefined) {
      const at = new Date(body.startedAt);
      if (Number.isNaN(at.getTime()))
        throw new BadRequestException('startedAt must be a date');
      d.planStartedAt = at;
    }
    if (body.extendDays) {
      const days = Number(body.extendDays);
      if (!Number.isInteger(days) || days < 1 || days > 3650)
        throw new BadRequestException('extendDays must be 1 to 3650');
      if (!d.planStartedAt)
        throw new BadRequestException(
          'This dairy has no dated paid plan to extend',
        );
      d.planStartedAt = new Date(
        new Date(d.planStartedAt).getTime() + days * 86_400_000,
      );
    }
    await this.distributors.getEntityManager().flush();
    await this.audit(adminUid, did, 'plan', before, PLAN_FIELDS(d), body.note);
    return { success: true, plan: planSummary(d) };
  }

  /** Adds messages or resets usage for a dairy, and records it in the audit log.
   */
  async changeQuota(adminUid: string, did: string, body: AdminQuotaChange) {
    const d = (await this.dairy(did)).plan!;
    const before = PLAN_FIELDS(d);
    if (body.addMessages !== undefined) {
      const n = Number(body.addMessages);
      if (!Number.isInteger(n) || n < 1 || n > 100_000)
        throw new BadRequestException('addMessages must be 1 to 100000');
      applyTopup(d, n);
    }
    if (body.resetUsage) {
      d.messagesLeft += d.messagesUsed;
      d.messagesUsed = 0;
    }
    await this.distributors.getEntityManager().flush();
    await this.audit(adminUid, did, 'quota', before, PLAN_FIELDS(d), body.note);
    return { success: true, plan: planSummary(d) };
  }

  /** Writes one admin action (before / after snapshot) to admin_audit.
   */
  private async audit(
    adminUid: string,
    did: string,
    action: string,
    before: object,
    after: object,
    note?: string,
  ) {
    await this.conn().execute(
      'INSERT INTO admin_audit (admin_uid, did, action, before, after, note) VALUES (?, ?, ?, CAST(? AS jsonb), CAST(? AS jsonb), ?)',
      [
        adminUid,
        did,
        action,
        JSON.stringify(before),
        JSON.stringify(after),
        note?.slice(0, 500) ?? null,
      ],
    );
  }
}
