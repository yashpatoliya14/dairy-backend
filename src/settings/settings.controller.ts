import { Body, Delete, Get, Patch, Put, Req, UseGuards, Controller } from '@nestjs/common';
import { IsBoolean, IsNumber, IsOptional, Min } from 'class-validator';
import type { Request } from 'express';
import { JwtAuthGuard } from '../guards/jwt-auth.guard.js';
import type { AuthenticatedUser } from '../auth/auth.types.js';
import { SettingsService } from './settings.service.js';

class UpdateSettingsDto {
  @IsOptional()
  @IsNumber()
  @Min(0)
  defaultLiters?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  defaultPrice?: number;

  @IsOptional()
  @IsBoolean()
  otherItemsEnabled?: boolean;
}

type AuthenticatedRequest = Request & { user: AuthenticatedUser };

@Controller('settings')
@UseGuards(JwtAuthGuard)
export class SettingsController {
  constructor(private readonly settingsService: SettingsService) {}

  @Get()
  get(@Req() request: AuthenticatedRequest) {
    return this.settingsService.get(request.user.sub);
  }

  /** The account's payment QR printed on PDF bills: { image: base64 | null }. */
  @Get('payment-qr')
  getPaymentQr(@Req() request: AuthenticatedRequest) {
    return this.settingsService.getPaymentQr(request.user.sub);
  }

  @Put('payment-qr')
  setPaymentQr(@Req() request: AuthenticatedRequest, @Body() body: { image?: unknown }) {
    return this.settingsService.setPaymentQr(request.user.sub, body?.image);
  }

  @Delete('payment-qr')
  removePaymentQr(@Req() request: AuthenticatedRequest) {
    return this.settingsService.setPaymentQr(request.user.sub, null);
  }

  @Patch()
  update(@Req() request: AuthenticatedRequest, @Body() dto: UpdateSettingsDto) {
    return this.settingsService.update(request.user.sub, dto);
  }
}
