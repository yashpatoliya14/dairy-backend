import { Controller, Get, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../guards/jwt-auth.guard.js';
import { publicCatalog } from './plan-catalog.js';
import { PlanCatalogService } from './plan-catalog.service.js';

/** The plans the app offers: names, prices, limits, yearly discount, extra-message packs, free trial. */
@Controller('api')
@UseGuards(JwtAuthGuard)
export class PlansController {
  constructor(private readonly catalog: PlanCatalogService) {}

  @Get('plans')
  plans() {
    return publicCatalog(this.catalog.get());
  }
}
