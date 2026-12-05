import {
  Entity,
  Index,
  ManyToOne,
  PrimaryKey,
  Property,
} from '@mikro-orm/decorators/legacy';
import { Distributor } from './distributor.entity.js';
import type { PlanSelection } from '../payments/plan-selection.js';

/** What an order buys: a plan, or extra messages ({ topup: messages }). */
export type PaymentSelection = Partial<PlanSelection> & { topup?: number };

/**
 * A Razorpay order for a plan or extra messages. Made as 'created' when the user taps Pay;
 * set to 'paid' once (by verify or the webhook), which applies [selection] to the plan.
 */
@Entity({ tableName: 'plan_payments' })
@Index({
  properties: ['distributor', 'createdAt'],
  name: 'idx_plan_payments_did',
})
export class PlanPayment {
  /** Razorpay order id. */
  @PrimaryKey({ type: 'string', length: 64, fieldName: 'order_id' })
  orderId!: string;

  @ManyToOne(() => Distributor, { fieldName: 'did', deleteRule: 'cascade' })
  distributor!: Distributor;

  /** In paise. */
  @Property({ type: 'integer' })
  amount!: number;

  @Property({ type: 'json', columnType: 'jsonb' })
  selection!: PaymentSelection;

  /** 'created' until paid; an old 'created' order counts as failed (see paymentStatus). */
  @Property({ type: 'string', length: 16, default: 'created' })
  status: string = 'created';

  /** Razorpay payment id, set when paid. */
  @Property({
    type: 'string',
    length: 64,
    fieldName: 'payment_id',
    nullable: true,
  })
  paymentId?: string | null;

  @Property({ type: 'datetime', fieldName: 'paid_at', nullable: true })
  paidAt?: Date | null;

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
