// Distributors module: admin views of dairies and plan metering.
import { Module } from '@nestjs/common';
import { MikroOrmModule } from '@mikro-orm/nestjs';
import { Distributor } from '../entities/distributor.entity.js';
import { Customer } from '../entities/customer.entity.js';
import { User } from '../entities/user.entity.js';
import { MilkEntry } from '../entities/milk-entry.entity.js';
import { PaymentEntry } from '../entities/payment-entry.entity.js';
import { AuthModule } from '../auth/auth.module.js';
import { DistributorsService } from './distributors.service.js';
import { DistributorsController } from './distributors.controller.js';
import { PlanService } from './plan.service.js';

/** Admin views of dairies, plus plan metering for sends.
 */
@Module({
  imports: [
    MikroOrmModule.forFeature([
      Distributor,
      Customer,
      User,
      MilkEntry,
      PaymentEntry,
    ]),
    AuthModule,
  ],
  controllers: [DistributorsController],
  providers: [DistributorsService, PlanService],
  exports: [MikroOrmModule, DistributorsService, PlanService],
})
export class DistributorsModule {}
