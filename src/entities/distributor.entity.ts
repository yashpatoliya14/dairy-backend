import {
  Entity,
  ManyToOne,
  OneToOne,
  PrimaryKey,
  Property,
} from '@mikro-orm/decorators/legacy';
import type { Rel } from '@mikro-orm/core';
import { DistributorPlan } from './distributor-plan.entity.js';
import { User } from './user.entity.js';

/** A dairy (one per distributor user).
 */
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

  /** Plan, trial and message balance; loaded with the distributor. */
  @OneToOne(() => DistributorPlan, (p) => p.distributor, {
    eager: true,
    nullable: true,
  })
  plan?: Rel<DistributorPlan>; // Rel<>: the two entities import each other (decorator metadata would hit an uninitialized class)

  @Property({
    type: 'datetime',
    fieldName: 'updated_at',
    defaultRaw: 'CURRENT_TIMESTAMP',
    onUpdate: () => new Date(),
  })
  updatedAt?: Date = new Date();
}
