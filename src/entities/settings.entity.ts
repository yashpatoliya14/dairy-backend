import {
  Entity,
  ManyToOne,
  PrimaryKey,
  Property,
  Unique,
} from '@mikro-orm/decorators/legacy';
import { Distributor } from './distributor.entity.js';

/** A dairy's app settings (default liters, price, theme...).
 */
@Entity({ tableName: 'settings' })
@Unique({ properties: ['distributor'] })
export class Settings {
  @PrimaryKey({ type: 'uuid', defaultRaw: 'gen_random_uuid()' })
  sid!: string;

  @Property({
    fieldName: 'default_price',
    type: 'decimal',
    precision: 10,
    scale: 2,
  })
  defaultPrice!: number;

  @Property({
    fieldName: 'default_liters',
    type: 'decimal',
    precision: 10,
    scale: 2,
  })
  defaultLiters!: number;

  @ManyToOne(() => Distributor, { fieldName: 'did', nullable: true })
  distributor?: Distributor;

  @Property({ type: 'boolean', fieldName: 'dark_mode', default: false })
  darkMode = false;

  @Property({ type: 'boolean', fieldName: 'light_mode', default: true })
  lightMode = true;

  /** Shows the "other item" inputs in the milk entry dialog. */
  @Property({
    type: 'boolean',
    fieldName: 'other_items_enabled',
    default: false,
  })
  otherItemsEnabled = false;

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
