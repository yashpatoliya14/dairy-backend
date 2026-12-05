// Customers module: customers, milk entries, payments and bills.
import { Module } from '@nestjs/common';
import { MikroOrmModule } from '@mikro-orm/nestjs';
import { AuthModule } from '../auth/auth.module.js';
import { Customer } from '../entities/customer.entity.js';
import { Distributor } from '../entities/distributor.entity.js';
import { User } from '../entities/user.entity.js';
import { MilkEntry } from '../entities/milk-entry.entity.js';
import { PaymentEntry } from '../entities/payment-entry.entity.js';
import { SettingsModule } from '../settings/settings.module.js';
import { WhatsAppModule } from '../whatsapp/whatsapp.module.js';
import { DistributorsModule } from '../distributors/distributors.module.js';
import { CustomersController } from './customers.controller.js';
import { CustomersService } from './customers.service.js';

/** Customers, milk entries, payments and bills.
 */
@Module({
  imports: [
    AuthModule,
    MikroOrmModule.forFeature([
      Customer,
      Distributor,
      User,
      MilkEntry,
      PaymentEntry,
    ]),
    SettingsModule,
    WhatsAppModule,
    DistributorsModule,
  ],
  controllers: [CustomersController],
  providers: [CustomersService],
})
export class CustomersModule {}
