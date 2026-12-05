import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { AdminAuthGuard } from '../guards/admin-auth.guard.js';
import type { AuthenticatedUser } from '../auth/auth.types.js';
import { AdminService, type AdminPlanChange, type AdminQuotaChange } from './admin.service.js';

type AdminRequest = Request & { user: AuthenticatedUser };

/** Any well-formed UUID (not only version 4). */
const DID = new ParseUUIDPipe({ version: 'all' });

/** Admin panel: revenue, purchases, and plan / message quota management. Admins only. */
@Controller('admin')
@UseGuards(AdminAuthGuard)
export class AdminController {
  constructor(private readonly admin: AdminService) {}

  @Get('revenue')
  revenue(@Query('from') from?: string, @Query('to') to?: string) {
    return this.admin.revenue(from, to);
  }

  @Get('plan-payments')
  planPayments(
    @Query('status') status?: string,
    @Query('did') did?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    return this.admin.planPayments({ status, did, from, to, page: Number(page), pageSize: Number(pageSize) });
  }

  @Get('distributors/:did/plan')
  dairyPlan(@Param('did', DID) did: string) {
    return this.admin.dairyPlan(did);
  }

  @Patch('distributors/:did/plan')
  changePlan(@Req() req: AdminRequest, @Param('did', DID) did: string, @Body() body: AdminPlanChange) {
    return this.admin.changePlan(req.user.sub, did, body ?? {});
  }

  @Patch('distributors/:did/quota')
  changeQuota(@Req() req: AdminRequest, @Param('did', DID) did: string, @Body() body: AdminQuotaChange) {
    return this.admin.changeQuota(req.user.sub, did, body ?? {});
  }
}
