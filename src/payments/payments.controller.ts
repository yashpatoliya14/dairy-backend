import { Body, Controller, HttpCode, Post, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import type { AuthenticatedUser } from '../auth/auth.types.js';
import { PaymentsService } from './payments.service.js';

type AuthenticatedRequest = Request & { user: AuthenticatedUser };

/** Dairy plan purchase with Razorpay Standard Checkout. */
@Controller('api')
@UseGuards(JwtAuthGuard)
export class PaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  /** Price for a plan selection, so the app shows exactly what will be charged. */
  @Post('plan-quote')
  @HttpCode(200)
  quote(@Body() body: unknown) {
    return this.payments.quote(body);
  }

  @Post('create-order')
  @HttpCode(200)
  createOrder(@Req() req: AuthenticatedRequest, @Body() body: unknown) {
    return this.payments.createOrder(req.user.sub, body);
  }

  @Post('verify-payment')
  @HttpCode(200)
  verifyPayment(@Req() req: AuthenticatedRequest, @Body() body: unknown) {
    return this.payments.verifyPayment(req.user.sub, body);
  }
}
