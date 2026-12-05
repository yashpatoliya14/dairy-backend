// Payments module: plan and message purchases through Razorpay.
import { Module } from '@nestjs/common';
import { MikroOrmModule } from '@mikro-orm/nestjs';
import { AuthModule } from '../auth/auth.module.js';
import { Distributor } from '../entities/distributor.entity.js';
import { PlanPayment } from '../entities/plan-payment.entity.js';
import { User } from '../entities/user.entity.js';
import {
  PaymentsController,
  RazorpayWebhookController,
} from './payments.controller.js';
import { PaymentsService } from './payments.service.js';

/** Razorpay plan and message purchases. */
@Module({
  // JwtAuthGuard needs the User and Distributor repositories in this module.
  imports: [
    AuthModule,
    MikroOrmModule.forFeature([Distributor, User, PlanPayment]),
  ],
  controllers: [PaymentsController, RazorpayWebhookController],
  providers: [PaymentsService],
})
export class PaymentsModule {}
