import {
  Entity,
  ManyToOne,
  PrimaryKey,
  Property,
} from '@mikro-orm/decorators/legacy';
import { User } from './user.entity.js';

@Entity({ tableName: 'distributors' })
export class Distributor {
  @PrimaryKey({ type: 'uuid', defaultRaw: 'gen_random_uuid()' })
  did!: string;

  @Property({ type: 'string', fieldName: 'dairy_name' })
  dairyName!: string;

  @Property({ type: 'boolean', fieldName: 'is_active', default: true })
  isActive = true;

  @ManyToOne(() => User, { fieldName: 'uid' })
  user!: User;

  @Property({
    type: 'datetime',
    defaultRaw: 'CURRENT_TIMESTAMP',
    fieldName: 'created_at',
    nullable: true,
  })
  createdAt?: Date = new Date();

  /** 'starter' | 'standard' (fixed plans) | 'custom' | null (trial / no plan). */
  @Property({ type: 'string', fieldName: 'plan_tier', nullable: true })
  planTier?: string | null;

  /** Paid plan customer count (1..100000); null = free trial / no plan. */
  @Property({ type: 'integer', fieldName: 'plan_customers', nullable: true })
  planCustomers?: number | null;

  @Property({ type: 'boolean', fieldName: 'plan_daily', default: false })
  planDaily?: boolean = false;

  @Property({ type: 'boolean', fieldName: 'plan_weekly', default: false })
  planWeekly?: boolean = false;

  @Property({ type: 'boolean', fieldName: 'plan_biweekly', default: false })
  planBiweekly?: boolean = false;

  @Property({ type: 'boolean', fieldName: 'plan_qr', default: false })
  planQr?: boolean = false;

  /** Billing period in months: 1, 3, 6 or 12. */
  @Property({ type: 'integer', fieldName: 'plan_period_months', default: 1 })
  planPeriodMonths?: number = 1;

  @Property({ type: 'datetime', fieldName: 'plan_started_at', nullable: true })
  planStartedAt?: Date | null;

  @Property({ type: 'string', fieldName: 'quota_month', nullable: true })
  quotaMonth?: string | null;

  @Property({ type: 'integer', fieldName: 'quota_used', default: 0 })
  quotaUsed?: number = 0;

  /** Restarts the free trial (test reset); null means the trial runs from signup. */
  @Property({ type: 'datetime', fieldName: 'trial_started_at', nullable: true })
  trialStartedAt?: Date | null;

  /** Month (YYYY-MM, IST) the extra messages in [topupMessages] are for. */
  @Property({ type: 'string', fieldName: 'topup_month', nullable: true })
  topupMonth?: string | null;

  @Property({ type: 'integer', fieldName: 'topup_messages', default: 0 })
  topupMessages?: number = 0;

  /** Day (YYYY-MM-DD, IST) that [sentDayCount] counts bill messages for. */
  @Property({ type: 'string', fieldName: 'sent_day', nullable: true })
  sentDay?: string | null;

  @Property({ type: 'integer', fieldName: 'sent_day_count', default: 0 })
  sentDayCount?: number = 0;
}
