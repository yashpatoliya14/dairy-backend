// Admin billing endpoints: revenue, plan payments and per-dairy plan changes.
import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { AdminAuthGuard } from '../guards/admin-auth.guard.js';
import type { AuthenticatedUser } from '../auth/auth.types.js';
import {
  AdminService,
  type AdminPlanChange,
  type AdminQuotaChange,
} from './admin.service.js';

type AdminRequest = Request & { user: AuthenticatedUser };

/** Any well-formed UUID (not only version 4). */
const DID = new ParseUUIDPipe({ version: 'all' });

/** Admin panel: revenue, purchases, and plan / message quota management. Admins only. */
@Controller('admin')
@UseGuards(AdminAuthGuard)
export class AdminController {
  constructor(private readonly admin: AdminService) {}

  /** GET /admin/revenue: plan revenue between two dates. */
  @Get('revenue')
  revenue(@Query('from') from?: string, @Query('to') to?: string) {
    return this.admin.revenue(from, to);
  }

  /** GET /admin/plan-payments: plan and top-up orders, newest first. */
  @Get('plan-payments')
  planPayments(
    @Query('status') status?: string,
    @Query('did') did?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    return this.admin.planPayments({
      status,
      did,
      from,
      to,
      page: Number(page),
      pageSize: Number(pageSize),
    });
  }

  /** GET /admin/plans: the plan catalog, dairies and revenue per plan, and its change history. */
  @Get('plans')
  plans() {
    return this.admin.plans();
  }

  /** PATCH /admin/plans/:section: edit one part of the catalog (starter, standard, custom, yearly, topup, trial, costs); audited. */
  @Patch('plans/:section')
  changeCatalog(
    @Req() req: AdminRequest,
    @Param('section') section: string,
    @Body() body: Record<string, unknown>,
  ) {
    return this.admin.changeCatalog(req.user.sub, section, body ?? {});
  }

  /** GET /admin/distributors/:did/plan: one dairy's plan and message balance. */
  @Get('distributors/:did/plan')
  dairyPlan(@Param('did', DID) did: string) {
    return this.admin.dairyPlan(did);
  }

  /** PATCH /admin/distributors/:did/plan: set a dairy's plan (audited). */
  @Patch('distributors/:did/plan')
  changePlan(
    @Req() req: AdminRequest,
    @Param('did', DID) did: string,
    @Body() body: AdminPlanChange,
  ) {
    return this.admin.changePlan(req.user.sub, did, body ?? {});
  }

  /** PATCH /admin/distributors/:did/quota: give messages or reset usage (audited). */
  @Patch('distributors/:did/quota')
  changeQuota(
    @Req() req: AdminRequest,
    @Param('did', DID) did: string,
    @Body() body: AdminQuotaChange,
  ) {
    return this.admin.changeQuota(req.user.sub, did, body ?? {});
  }
}
