// Admin billing reports and audited plan / message changes.
import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@mikro-orm/nestjs';
import { EntityRepository } from '@mikro-orm/postgresql';
import { Distributor } from '../entities/distributor.entity.js';
import { PlanPayment } from '../entities/plan-payment.entity.js';
import {
  PLAN_PERIODS,
  isFixedTier,
  isPlanCustomers,
  periodPriceOf,
  planSummary,
  readTerms,
  termsFor,
  type PlanFields,
} from '../distributors/plan.js';
import { applyTopup, grantPlanMessages } from '../payments/plan-selection.js';
import { PlanCatalogService } from '../plans/plan-catalog.service.js';
import {
  describePayment,
  planStats,
  summarizeDairies,
  summarizeRevenue,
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
  /** Start a fresh free trial: the catalog's days and messages (removes any paid plan). */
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

/** Snapshot of the plan fields, stored in the audit log before and after a change. */
const PLAN_FIELDS = (d: PlanFields) => ({
  planTier: d.planTier ?? null,
  planCustomers: d.planCustomers ?? null,
  planPrice: readTerms(d.planTerms)?.periodPrice ?? null,
  planPeriodMonths: d.planPeriodMonths ?? 1,
  planStartedAt: d.planStartedAt ?? null,
  trialStartedAt: d.trialStartedAt ?? null,
  messagesLeft: d.messagesLeft ?? 0,
  messagesUsed: d.messagesUsed ?? 0,
});

/** [from, to) filter for a date column, or undefined when neither is given. */
const dateRange = (from?: string, to?: string) =>
  from || to
    ? {
        ...(from && { $gte: new Date(from) }),
        ...(to && { $lt: new Date(to) }),
      }
    : undefined;

/** Admin billing reports and plan changes; every change is written to admin_audit. */
@Injectable()
export class AdminService {
  constructor(
    @InjectRepository(Distributor)
    private readonly distributors: EntityRepository<Distributor>,
    @InjectRepository(PlanPayment)
    private readonly payments: EntityRepository<PlanPayment>,
    private readonly catalog: PlanCatalogService,
  ) {}

  /** Raw SQL connection for admin_audit (no entity: insert-only). */
  private conn() {
    return this.distributors.getEntityManager().getConnection();
  }

  /** Loads a distributor with its user, or throws 404. */
  private async dairy(did: string) {
    const d = await this.distributors.findOne({ did }, { populate: ['user'] });
    if (!d) throw new NotFoundException(`Dairy ${did} not found`);
    return d;
  }

  /** Revenue (paid orders) in [from, to], plus plan counts and this month's WhatsApp usage. */
  async revenue(from?: string, to?: string) {
    const paidAt = dateRange(from, to);
    const rows = await this.payments.find({
      status: 'paid',
      ...(paidAt && { paidAt }),
    });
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
    const createdAt = dateRange(q.from, q.to);
    const rows = await this.payments.find(
      {
        ...(q.did && { distributor: { did: q.did } }),
        ...(createdAt && { createdAt }),
      },
      {
        populate: ['distributor.user'],
        orderBy: { createdAt: 'desc' },
      },
    );
    const now = new Date();
    const items = rows
      .map((r) => ({
        ...describePayment(r, now),
        did: r.distributor.did,
        dairyName: r.distributor.dairyName ?? '',
        phone: r.distributor.user?.phoneNumber ?? '',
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

  /** Sets a dairy's tier, period or trial, and records it in the audit log. */
  async changePlan(adminUid: string, did: string, body: AdminPlanChange) {
    const d = (await this.dairy(did)).plan!;
    const cat = this.catalog.get();
    const before = PLAN_FIELDS(d);
    const startedAt = body.startedAt ? new Date(body.startedAt) : null;
    if (startedAt && Number.isNaN(startedAt.getTime()))
      throw new BadRequestException('startedAt must be a date');
    if (body.restartTrial) {
      d.planTier = null;
      d.planCustomers = null;
      d.planTerms = null;
      d.planStartedAt = null;
      d.trialStartedAt = new Date();
      d.messagesLeft = cat.trial.messages;
      d.messagesUsed = 0;
    }
    if (body.tier !== undefined) {
      if (body.tier === null) {
        d.planTier = null;
        d.planCustomers = null;
        d.planTerms = null;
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
        // Admins may set any plan, also one no longer on sale; it gets today's catalog terms.
        const terms = termsFor(body.tier, body.customers, months, cat);
        const selection = {
          tier: body.tier,
          periodMonths: months,
          customers: body.customers ?? null,
          terms,
        };
        d.planTier = body.tier;
        d.planCustomers = terms.customers;
        d.planTerms = terms;
        d.planPeriodMonths = months;
        d.planStartedAt = startedAt ?? new Date();
        grantPlanMessages(d, selection);
      }
    } else if (body.periodMonths !== undefined) {
      if (!PLAN_PERIODS[body.periodMonths])
        throw new BadRequestException('periodMonths must be 1 or 12');
      d.planPeriodMonths = body.periodMonths;
      // Same plan, other period: only the period price follows.
      const terms = readTerms(d.planTerms);
      if (terms)
        d.planTerms = {
          ...terms,
          periodPrice: periodPriceOf(terms.listPrice, body.periodMonths, cat),
        };
    }
    if (startedAt && body.tier === undefined) d.planStartedAt = startedAt;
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

  /** Adds messages or resets usage for a dairy, and records it in the audit log. */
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

  /** The plan catalog (also our costs), how each plan is doing, and the latest catalog changes. */
  async plans() {
    const dairies = await this.distributors.findAll();
    const paid = await this.payments.find({ status: 'paid' });
    return {
      catalog: this.catalog.get(),
      stats: planStats(
        dairies.map((d) => d.plan!),
        paid,
      ),
      history: await this.catalog.history(),
    };
  }

  /** Edits one part of the catalog (a plan, yearly, extra messages, trial or costs); audited. */
  async changeCatalog(
    adminUid: string,
    section: string,
    body: Record<string, unknown>,
  ) {
    const { note, ...patch } = body ?? {};
    const catalog = await this.catalog.update(
      adminUid,
      section,
      patch,
      typeof note === 'string' ? note : undefined,
    );
    return { success: true, catalog };
  }

  /** Writes one admin action (before / after snapshot) to admin_audit. */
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
