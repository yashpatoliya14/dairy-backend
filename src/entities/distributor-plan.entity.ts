import {
  Entity,
  OneToOne,
  PrimaryKey,
  Property,
} from '@mikro-orm/decorators/legacy';
import type { Rel } from '@mikro-orm/core';
import { Distributor } from './distributor.entity.js';
import type { PlanTerms, PlanTier } from '../distributors/plan.js';

/**
 * A distributor's subscription: plan, trial and message balance. One row per distributor,
 * made at signup (and backfilled by run-migration.ts). Property names match PlanFields.
 */
@Entity({ tableName: 'distributor_plans' })
export class DistributorPlan {
  @PrimaryKey({ type: 'uuid', defaultRaw: 'gen_random_uuid()' })
  pid!: string;

  @OneToOne(() => Distributor, {
    fieldName: 'did',
    owner: true,
    unique: true,
    deleteRule: 'cascade',
  })
  distributor!: Rel<Distributor>; // Rel<>: see Distributor.plan

  /** null = free trial / no plan. */
  @Property({ type: 'string', fieldName: 'tier', nullable: true })
  planTier?: PlanTier | null;

  /** Customers the plan allows (Starter 100, Standard 200, Custom 300, 400...); null = no plan. */
  @Property({ type: 'integer', fieldName: 'customers', nullable: true })
  planCustomers?: number | null;

  /** What the plan gives and costs, fixed when bought or set by an admin (catalog edits never change it). */
  @Property({ type: 'json', fieldName: 'terms', nullable: true })
  planTerms?: PlanTerms | null;

  /** 1 (monthly) or 12 (yearly). */
  @Property({ type: 'integer', fieldName: 'period_months', default: 1 })
  planPeriodMonths?: number = 1;

  /** Start of the paid period; it renews periodMonths later. */
  @Property({ type: 'datetime', fieldName: 'started_at', nullable: true })
  planStartedAt?: Date | null;

  /** Start of the free trial: signup, or a test reset. */
  @Property({ type: 'datetime', fieldName: 'trial_started_at', nullable: true })
  trialStartedAt?: Date | null;

  /**
   * Messages the distributor can still send: the plan's messages are added on purchase,
   * top-ups add more, and each send takes one off. No monthly reset.
   */
  @Property({ type: 'integer', fieldName: 'messages_left', default: 0 })
  messagesLeft: number = 0;

  /** Messages sent since the last plan purchase; quota shown in the app = left + used. */
  @Property({ type: 'integer', fieldName: 'messages_used', default: 0 })
  messagesUsed: number = 0;

  /** Day (YYYY-MM-DD, IST) that [sentDayCount] counts bill messages for. */
  @Property({ type: 'string', fieldName: 'sent_day', nullable: true })
  sentDay?: string | null;

  @Property({ type: 'integer', fieldName: 'sent_day_count', default: 0 })
  sentDayCount?: number = 0;

  /** Month (YYYY-MM, IST) that [sentMonthCount] counts every WhatsApp message for (admin dashboard). */
  @Property({ type: 'string', fieldName: 'sent_month', nullable: true })
  sentMonth?: string | null;

  @Property({ type: 'integer', fieldName: 'sent_month_count', default: 0 })
  sentMonthCount?: number = 0;

  @Property({
    type: 'datetime',
    fieldName: 'created_at',
    defaultRaw: 'CURRENT_TIMESTAMP',
  })
  createdAt?: Date = new Date();

  @Property({
    type: 'datetime',
    fieldName: 'updated_at',
    defaultRaw: 'CURRENT_TIMESTAMP',
    onUpdate: () => new Date(),
  })
  updatedAt?: Date = new Date();
}
