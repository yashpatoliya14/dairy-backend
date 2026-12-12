// Auth endpoints: signup, login, email codes, password and profile.
import {
  Body,
  Controller,
  Delete,
  Get,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { AuthService } from './auth.service.js';
import { JwtAuthGuard } from '../guards/jwt-auth.guard.js';
import type { AuthenticatedUser } from './auth.types.js';
import { Limits, RateLimit } from '../guards/rate-limit.guard.js';
import { ChangePasswordDto } from './dto/change-password.dto.js';
import { GoogleCompleteDto, GoogleLoginDto } from './dto/google-login.dto.js';
import { ForgotPasswordDto } from './dto/forgot-password.dto.js';
import { LoginDto } from './dto/login.dto.js';
import { ResendVerificationDto } from './dto/resend-verification.dto.js';
import { ResetPasswordDto } from './dto/reset-password.dto.js';
import { SignupDto } from './dto/signup.dto.js';
import { UpdateProfileDto } from './dto/update-profile.dto.js';
import { VerifyEmailDto } from './dto/verify-email.dto.js';

/** Signup, login, email verification, password reset and profile. */
@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  /** POST /auth/signup: creates the account and emails a verification code. */
  @Post('signup')
  @RateLimit(...Limits.signup)
  signup(@Body() dto: SignupDto) {
    return this.authService.signup(dto);
  }

  /** POST /auth/verify-email: confirms the emailed code. */
  @Post('verify-email')
  @RateLimit(...Limits.code)
  verifyEmail(@Body() dto: VerifyEmailDto) {
    return this.authService.verifyEmail(dto);
  }

  /** POST /auth/resend-verification: emails a new code. */
  @Post('resend-verification')
  @RateLimit(...Limits.email)
  resendVerification(@Body() dto: ResendVerificationDto) {
    return this.authService.resendVerification(dto);
  }

  /** POST /auth/forgot-password: emails a reset code. */
  @Post('forgot-password')
  @RateLimit(...Limits.email)
  forgotPassword(@Body() dto: ForgotPasswordDto) {
    return this.authService.forgotPassword(dto);
  }

  /** POST /auth/reset-password: sets a new password with the reset code. */
  @Post('reset-password')
  @RateLimit(...Limits.code)
  resetPassword(@Body() dto: ResetPasswordDto) {
    return this.authService.resetPassword(dto);
  }

  /** POST /auth/login: distributor login, returns a JWT. */
  @Post('login')
  @RateLimit(...Limits.login)
  login(@Body() dto: LoginDto) {
    return this.authService.login(dto);
  }

  /** POST /auth/google: sign in or create the account with a Google ID token. */
  @Post('google')
  @RateLimit(...Limits.google)
  google(@Body() dto: GoogleLoginDto) {
    return this.authService.googleLogin(dto.idToken);
  }

  /** POST /auth/google/complete: setup page submitted; creates the Google account and signs in. */
  @Post('google/complete')
  @RateLimit(...Limits.google)
  googleComplete(@Body() dto: GoogleCompleteDto) {
    return this.authService.completeGoogleSignup(dto);
  }

  /** POST /auth/admin/login: admin panel login. */
  @Post('admin/login')
  @RateLimit(...Limits.login)
  adminLogin(@Body() dto: LoginDto) {
    return this.authService.adminLogin(dto);
  }

  /** GET /auth/profile: the signed-in user's profile. */
  @Get('profile')
  @UseGuards(JwtAuthGuard)
  profile(@Req() request: Request & { user: AuthenticatedUser }) {
    return this.authService.profile(request.user.sub);
  }

  /** DELETE /auth/account: deletes the signed-in account (soft); signing in again restores it. */
  @Delete('account')
  @UseGuards(JwtAuthGuard)
  deleteAccount(@Req() request: Request & { user: AuthenticatedUser }) {
    return this.authService.deleteAccount(request.user.sub);
  }

  /** PATCH /auth/profile: updates name, phone or dairy name. */
  @Patch('profile')
  @UseGuards(JwtAuthGuard)
  updateProfile(
    @Req() request: Request & { user: AuthenticatedUser },
    @Body() dto: UpdateProfileDto,
  ) {
    return this.authService.updateProfile(request.user.sub, dto);
  }

  /** PATCH /auth/password: changes the password (needs the current one). */
  @Patch('password')
  @UseGuards(JwtAuthGuard)
  changePassword(
    @Req() request: Request & { user: AuthenticatedUser },
    @Body() dto: ChangePasswordDto,
  ) {
    return this.authService.changePassword(request.user.sub, dto);
  }
}
