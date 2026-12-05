import { Module } from '@nestjs/common';
import { MikroOrmModule } from '@mikro-orm/nestjs';
import { Distributor } from '../entities/distributor.entity.js';
import { PlanPayment } from '../entities/plan-payment.entity.js';
import { User } from '../entities/user.entity.js';
import { AuthModule } from '../auth/auth.module.js';
import { AdminController } from './admin.controller.js';
import { AdminService } from './admin.service.js';

/** Admin-only billing and plan management. */
@Module({
  imports: [
    MikroOrmModule.forFeature([Distributor, User, PlanPayment]),
    AuthModule,
  ],
  controllers: [AdminController],
  providers: [AdminService],
})
export class AdminModule {}
