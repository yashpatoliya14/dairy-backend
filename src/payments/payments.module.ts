import { Module } from '@nestjs/common';
import { MikroOrmModule } from '@mikro-orm/nestjs';
import { AuthModule } from '../auth/auth.module.js';
import { Distributor } from '../entities/distributor.entity.js';
import { PaymentsController } from './payments.controller.js';
import { PaymentsService } from './payments.service.js';

@Module({
  imports: [AuthModule, MikroOrmModule.forFeature([Distributor])],
  controllers: [PaymentsController],
  providers: [PaymentsService],
})
export class PaymentsModule {}
