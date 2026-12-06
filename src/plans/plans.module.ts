import { Global, Module } from '@nestjs/common';
import { MikroOrmModule } from '@mikro-orm/nestjs';
import { AuthModule } from '../auth/auth.module.js';
import { Distributor } from '../entities/distributor.entity.js';
import { User } from '../entities/user.entity.js';
import { PlanCatalogService } from './plan-catalog.service.js';
import { PlansController } from './plans.controller.js';

/** The plan catalog, loaded once and shared by every module that prices or limits plans. */
@Global()
@Module({
  // JwtAuthGuard needs the User and Distributor repositories in this module.
  imports: [AuthModule, MikroOrmModule.forFeature([Distributor, User])],
  controllers: [PlansController],
  providers: [PlanCatalogService],
  exports: [PlanCatalogService],
})
export class PlansModule {}
