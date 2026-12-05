import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  DistributorsService,
  CustomerFilterQuery,
} from './distributors.service.js';
import type { UpdatePlanBody } from './distributors.service.js';
import { AdminAuthGuard } from '../guards/admin-auth.guard.js';

/** Admin panel: dairies, their customers and stats.
 */
@Controller('distributors')
@UseGuards(AdminAuthGuard)
export class DistributorsController {
  constructor(private readonly distributorsService: DistributorsService) {}

  /** GET /distributors/stats: totals across all dairies.
   */
  @Get('stats')
  getStats() {
    return this.distributorsService.getStats();
  }

  /** GET /distributors/transactions: recent customer payments.
   */
  @Get('transactions')
  getTransactions() {
    return this.distributorsService.getTransactions();
  }

  /** GET /distributors/customers: customers of all dairies, filtered.
   */
  @Get('customers')
  listCustomers(
    @Query('distributorId') distributorId?: string,
    @Query('distributorName') distributorName?: string,
    @Query('search') search?: string,
    @Query('status') status?: 'active' | 'inactive' | 'all',
  ) {
    const filter: CustomerFilterQuery = {
      distributorId,
      distributorName,
      search,
      status,
    };
    return this.distributorsService.listCustomers(filter);
  }

  /** GET /distributors/customers/:cid: one customer in detail.
   */
  @Get('customers/:cid')
  getCustomerDetails(@Param('cid') cid: string) {
    return this.distributorsService.getCustomerDetails(cid);
  }

  /** GET /distributors/:did: one dairy in detail.
   */
  @Get(':did')
  getDistributorDetails(@Param('did') did: string) {
    return this.distributorsService.getDistributorDetails(did);
  }

  /** PATCH /distributors/:did/status: activates or deactivates a dairy.
   */
  @Patch(':did/status')
  updateStatus(@Param('did') did: string, @Body() body: { isActive: boolean }) {
    const isActive = body?.isActive === true;
    return this.distributorsService.updateStatus(did, isActive);
  }

  /** PATCH /distributors/:did/plan: changes a dairy's plan.
   */
  @Patch(':did/plan')
  updatePlan(@Param('did') did: string, @Body() body: UpdatePlanBody) {
    return this.distributorsService.updatePlan(did, body);
  }

  /** GET /distributors: all dairies with plan and usage.
   */
  @Get()
  listDistributors(
    @Query('search') search?: string,
    @Query('status') status?: 'active' | 'inactive' | 'all',
  ) {
    return this.distributorsService.listDistributors(search, status);
  }
}
