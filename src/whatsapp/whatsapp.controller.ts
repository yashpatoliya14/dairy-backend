import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Headers,
  HttpCode,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { AdminAuthGuard } from '../guards/admin-auth.guard.js';
import { Limits, RateLimit } from '../guards/rate-limit.guard.js';
import { JwtAuthGuard } from '../guards/jwt-auth.guard.js';
import type { AuthenticatedUser } from '../auth/auth.types.js';
import { WhatsAppService } from './whatsapp.service.js';
import { PlanService } from '../distributors/plan.service.js';
import type { MessageKind } from '../distributors/plan.js';
import type { MetaWebhookPayload } from './whatsapp.service.js';
import {
  BulkTemplateMessageDto,
  SendBillMessageRequest,
  SendDailyEntryBulkDto,
  SendDailyEntryDto,
  SendTemplateMessageRequest,
  SendTextMessageRequest,
  UpdateDailyMessageStatusDto,
} from './whatsapp.dto.js';

type AuthenticatedRequest = Request & { user: AuthenticatedUser };

@Controller('whatsapp')
export class WhatsAppController {
  constructor(
    private readonly whatsappService: WhatsAppService,
    private readonly plans?: PlanService,
  ) {}

  /** Every paid WhatsApp send goes through the distributor's plan quota. */
  private metered<T>(req: AuthenticatedRequest, kind: MessageKind, count: number, send: () => Promise<T>) {
    return this.plans ? this.plans.run(req.user.sub, kind, count, send) : send();
  }

  @Get('webhook')
  verifyWebhook(
    @Query('hub.mode') mode: string,
    @Query('hub.verify_token') token: string,
    @Query('hub.challenge') challenge: string,
  ) {
    const result = this.whatsappService.verifyWebhook(mode, token, challenge);
    if (!result) throw new ForbiddenException('Forbidden');
    return result;
  }

  @Post('webhook')
  @HttpCode(200)
  handleWebhook(
    @Req() req: Request & { rawBody?: Buffer },
    @Headers('x-hub-signature-256') signature: string | undefined,
    @Body() body: MetaWebhookPayload,
  ) {
    if (!this.whatsappService.webhookSignatureOk(req.rawBody, signature)) {
      throw new ForbiddenException('Invalid signature');
    }
    this.whatsappService.processWebhookPayload(body);
    return 'EVENT_RECEIVED';
  }

  @UseGuards(JwtAuthGuard)
  @Get('daily-summary')
  getDailySummary(
    @Req() request: AuthenticatedRequest,
    @Query('date') date?: string,
  ) {
    return this.whatsappService.getDailySummary(request.user.sub, date);
  }

  @UseGuards(JwtAuthGuard)
  @Post('daily-message-status')
  updateDailyMessageStatus(
    @Req() request: AuthenticatedRequest,
    @Body() dto: UpdateDailyMessageStatusDto,
  ) {
    return this.whatsappService.updateMessageStatus(request.user.sub, dto);
  }

  @UseGuards(JwtAuthGuard)
  @Post('send-daily-entry')
  @RateLimit(...Limits.whatsapp)
  sendDailyEntry(
    @Req() request: AuthenticatedRequest,
    @Body() dto: SendDailyEntryDto,
  ) {
    return this.whatsappService.sendDailyEntry(request.user.sub, dto);
  }

  @UseGuards(JwtAuthGuard)
  @Post('send-daily-entry-bulk')
  @RateLimit(...Limits.whatsapp)
  sendDailyEntryBulk(
    @Req() request: AuthenticatedRequest,
    @Body() dto: SendDailyEntryBulkDto,
  ) {
    return this.whatsappService.sendBulkDailyEntries(request.user.sub, dto);
  }

  @UseGuards(JwtAuthGuard)
  @Get('bulk-job/:jobId')
  getBulkJobStatus(@Param('jobId') jobId: string) {
    const job = this.whatsappService.getBulkJobStatus(jobId);
    if (!job) {
      throw new NotFoundException(`Bulk message job ${jobId} not found`);
    }
    return job;
  }

  @UseGuards(JwtAuthGuard)
  @Get('customers/:customerId/history')
  getCustomerHistory(
    @Req() request: AuthenticatedRequest,
    @Param('customerId') customerId: string,
  ) {
    return this.whatsappService.getCustomerMessageHistory(
      request.user.sub,
      customerId,
    );
  }

  @UseGuards(JwtAuthGuard)
  @Post('send-text')
  @RateLimit(...Limits.whatsapp)
  sendText(@Req() request: AuthenticatedRequest, @Body() dto: SendTextMessageRequest) {
    return this.metered(request, 'bill', 1, () => this.whatsappService.sendTextMessage(dto));
  }

  /**
   * POST /whatsapp/send-bill
   * Send an auto-generated milk delivery bill to a customer.
   */
  @UseGuards(JwtAuthGuard)
  @Post('send-bill')
  @RateLimit(...Limits.whatsapp)
  sendBill(@Req() request: AuthenticatedRequest, @Body() dto: SendBillMessageRequest) {
    const kind = dto.type === 'monthly' ? 'bill' : (dto.type ?? 'daily');
    return this.metered(request, kind, 1, async () => {
      const result = dto.language
        ? await this.whatsappService.sendLocalizedBill(request.user.sub, dto)
        : await this.whatsappService.sendBillMessage(dto);
      await this.whatsappService.logBill(request.user.sub, dto, result);
      return result;
    });
  }

  @UseGuards(JwtAuthGuard)
  @Post('send-template')
  @RateLimit(...Limits.whatsapp)
  sendTemplate(@Req() request: AuthenticatedRequest, @Body() dto: SendTemplateMessageRequest) {
    return this.metered(request, 'bill', 1, () => this.whatsappService.sendTemplateMessage(dto));
  }

  @UseGuards(JwtAuthGuard)
  @Post('send-bulk')
  @RateLimit(...Limits.whatsapp)
  sendBulk(@Req() request: AuthenticatedRequest, @Body() dto: BulkTemplateMessageDto) {
    // shortcut: failed sends inside the bulk are not refunded; refund per item if this endpoint gets real use
    return this.metered(request, 'bill', dto.customers.length, () =>
      this.whatsappService.sendBulkTemplateMessages(
        dto.customers,
        dto.templateName,
        dto.languageCode,
      ),
    );
  }

  // Admin only: uses the company WhatsApp token on Meta's API.
  @UseGuards(AdminAuthGuard)
  @Get('inspect/:id')
  inspectNode(@Param('id') id: string) {
    return this.whatsappService.inspectNode(id);
  }

  // Admin only: uses the company WhatsApp token on Meta's API.
  @UseGuards(AdminAuthGuard)
  @Get('templates')
  listTemplates() {
    return this.whatsappService.listTemplates();
  }

  // Admin only: uses the company WhatsApp token on Meta's API.
  @UseGuards(AdminAuthGuard)
  @Post('create-bill-template')
  createBillTemplate() {
    return this.whatsappService.createBillTemplate();
  }

  // Admin only: uses the company WhatsApp token on Meta's API.
  @UseGuards(AdminAuthGuard)
  @Get('debug')
  getDebug() {
    return this.whatsappService.getDiagnostics();
  }
}
