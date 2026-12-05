// Payment endpoints: Razorpay orders, verification and webhook.
import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { JwtAuthGuard } from '../guards/jwt-auth.guard.js';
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
  quote(@Req() req: AuthenticatedRequest, @Body() body: unknown) {
    return this.payments.quote(req.user.sub, body);
  }

  /** POST /api/create-order: Razorpay order for a plan.
   */
  @Post('create-order')
  @HttpCode(200)
  createOrder(@Req() req: AuthenticatedRequest, @Body() body: unknown) {
    return this.payments.createOrder(req.user.sub, body);
  }

  /** Razorpay order for extra WhatsApp messages this month; verified like a plan payment. */
  @Post('create-topup-order')
  @HttpCode(200)
  createTopupOrder(@Req() req: AuthenticatedRequest, @Body() body: unknown) {
    return this.payments.createTopupOrder(req.user.sub, body);
  }

  /** The signed-in dairy's purchases: plans and extra messages, newest first. */
  @Get('payments/history')
  history(@Req() req: AuthenticatedRequest, @Query('page') page?: string) {
    return this.payments.history(req.user.sub, Number(page) || 1);
  }

  /** Test server only: clear the plan and restart the free trial. */
  @Post('dev/reset-plan')
  @HttpCode(200)
  resetPlan(@Req() req: AuthenticatedRequest) {
    return this.payments.resetForTesting(req.user.sub);
  }

  /** POST /api/verify-payment: confirms a payment and turns the plan on.
   */
  @Post('verify-payment')
  @HttpCode(200)
  verifyPayment(@Req() req: AuthenticatedRequest, @Body() body: unknown) {
    return this.payments.verifyPayment(req.user.sub, body);
  }
}

/** Called by Razorpay (no app login): signed with RAZORPAY_WEBHOOK_SECRET over the raw body. */
@Controller('api')
export class RazorpayWebhookController {
  constructor(private readonly payments: PaymentsService) {}

  /** POST /api/razorpay-webhook: Razorpay's server-side payment notice.
   */
  @Post('razorpay-webhook')
  @HttpCode(200)
  webhook(
    @Req() req: Request & { rawBody?: Buffer },
    @Headers('x-razorpay-signature') signature?: string,
  ) {
    return this.payments.handleWebhook(req.rawBody, signature, req.body);
  }
}
