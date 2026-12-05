import 'dotenv/config';
import { defineConfig } from '@mikro-orm/postgresql';
import { Customer } from './src/entities/customer.entity.js';
import { Distributor } from './src/entities/distributor.entity.js';
import { DistributorPlan } from './src/entities/distributor-plan.entity.js';
import { Settings } from './src/entities/settings.entity.js';
import { User } from './src/entities/user.entity.js';
import { MilkEntry } from './src/entities/milk-entry.entity.js';
import { MessageLog } from './src/entities/message-log.entity.js';
import { PaymentEntry } from './src/entities/payment-entry.entity.js';
import { PlanPayment } from './src/entities/plan-payment.entity.js';

export default defineConfig({
  clientUrl: process.env.DATABASE_URL,
  schema: 'public',
  entities: [User, Distributor, Customer, Settings, MilkEntry, MessageLog, PaymentEntry, DistributorPlan, PlanPayment],
  migrations: {
    path: './dist/migrations',
    pathTs: './src/migrations',
  },
});
