// Account logic: signup, login, tokens, email codes and profile updates.
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectRepository } from '@mikro-orm/nestjs';
import { EntityRepository } from '@mikro-orm/postgresql';
import { JwtService } from '@nestjs/jwt';
import axios from 'axios';
import bcrypt from 'bcrypt';
import { randomUUID } from 'node:crypto';
import { Distributor } from '../entities/distributor.entity.js';
import { DistributorPlan } from '../entities/distributor-plan.entity.js';
import { currentPlanCatalog } from '../distributors/plan.js';
import { User, UserRole } from '../entities/user.entity.js';
import { ChangePasswordDto } from './dto/change-password.dto.js';
import { ForgotPasswordDto } from './dto/forgot-password.dto.js';
import { GoogleCompleteDto } from './dto/google-login.dto.js';
import { LoginDto } from './dto/login.dto.js';
import { ResendVerificationDto } from './dto/resend-verification.dto.js';
import { ResetPasswordDto } from './dto/reset-password.dto.js';
import { SignupDto } from './dto/signup.dto.js';
import { UpdateProfileDto } from './dto/update-profile.dto.js';
import { VerifyEmailDto } from './dto/verify-email.dto.js';
import { MailService } from './mail.service.js';
import { dairyOf } from '../guards/jwt-auth.guard.js';
import { createHash, randomInt } from 'node:crypto';
import {
  getPhoneSearchVariants,
  isPhoneNumber,
  isValidEmail,
  normalizePhone,
} from '../utils/auth.utils.js';

/** The Web OAuth client the app passes as serverClientId; GOOGLE_CLIENT_IDS (comma-separated) overrides it. */
const GOOGLE_WEB_CLIENT_ID =
  '194931445554-lk6nnuelqbb8jtgapq8so9a4vdtjd5g3.apps.googleusercontent.com';

/** JWT purpose of the token that lets /auth/google/complete create a Google account. */
const GOOGLE_SETUP = 'google-setup';

/** The ID token fields Google's tokeninfo returns that sign-in uses. */
interface GoogleClaims {
  aud: string;
  iss: string;
  email: string;
  email_verified: string | boolean;
  given_name?: string;
  family_name?: string;
}

/** Accounts, login tokens, verification and password reset codes. */
@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  /** Wrong OTP guesses per email+purpose; the code is voided at the limit so it can't be brute-forced. */
  // shortcut: in-memory, so counts reset on restart and aren't shared across instances; move to the users table if the API scales out.
  private readonly otpFailures = new Map<string, number>();
  private static readonly MAX_OTP_ATTEMPTS = 5;
  constructor(
    @InjectRepository(User)
    private readonly users: EntityRepository<User>,
    @InjectRepository(Distributor)
    private readonly distributors: EntityRepository<Distributor>,
    private readonly jwtService: JwtService,
    private readonly mailService: MailService,
  ) {}

  /** Creates user, distributor and trial plan, then emails a verification code. */
  async signup(dto: SignupDto) {
    const rawEmail = dto.email?.trim() ?? '';
    const email = rawEmail.toLowerCase();
    if (!isValidEmail(email)) {
      throw new BadRequestException('Please enter a valid email address');
    }

    let normalizedPhone: string | undefined = undefined;
    if (dto.phoneNumber) {
      const rawPhone = dto.phoneNumber.trim();
      if (!isPhoneNumber(rawPhone)) {
        throw new BadRequestException(
          'Please enter a valid 10-15 digit mobile number',
        );
      }
      normalizedPhone = normalizePhone(rawPhone);
      const existingPhoneUser = await this.users.findOne({
        phoneNumber: { $in: getPhoneSearchVariants(rawPhone) },
      });
      if (existingPhoneUser) {
        const dist = await this.distributors.findOne({
          user: existingPhoneUser,
        });
        if ((dist && !dist.isActive) || existingPhoneUser.isActive === false) {
          throw new ForbiddenException(
            'This distributor account has been deactivated and cannot be reopened. Please contact support.',
          );
        }
        if (existingPhoneUser.email !== email) {
          throw new ConflictException('Mobile number is already registered');
        }
      }
    }

    const existingEmailUser = await this.users.findOne({ email });
    if (existingEmailUser) {
      const dist = await this.distributors.findOne({ user: existingEmailUser });
      if ((dist && !dist.isActive) || existingEmailUser.isActive === false) {
        throw new ForbiddenException(
          'This distributor account has been deactivated and cannot be reopened. Please contact support.',
        );
      }
      if (existingEmailUser.emailVerified) {
        throw new ConflictException('Email is already registered');
      }

      // If user exists but is not yet verified, update credentials & send fresh OTP
      existingEmailUser.passwordHash = await bcrypt.hash(dto.password, 12);
      existingEmailUser.firstName = dto.firstName.trim();
      existingEmailUser.lastName = dto.lastName.trim();
      existingEmailUser.name = `${dto.firstName.trim()} ${dto.lastName.trim()}`;
      if (normalizedPhone) {
        existingEmailUser.phoneNumber = normalizedPhone;
      }
      if (dist) {
        dist.dairyName = dto.dairyName.trim();
      }
      const code = this.createCode();
      existingEmailUser.verificationCodeHash = this.hashCode(code);
      existingEmailUser.verificationExpiresAt = this.expiresAt();
      await this.users.getEntityManager().flush();

      this.mailService
        .sendCode(email, code, 'verify')
        .catch((err: any) =>
          this.logger.error(
            `Async email dispatch failed for signup (${email}): ${err?.message || err}`,
          ),
        );

      return {
        message: 'Verification code sent to your email address',
        email: existingEmailUser.email,
        needsVerification: true,
      };
    }

    const inactiveDist = await this.distributors.findOne({
      dairyName: dto.dairyName.trim(),
      isActive: false,
    });
    if (inactiveDist) {
      throw new ForbiddenException(
        'This dairy account has been deactivated and cannot be reopened. Please contact support.',
      );
    }

    const code = this.createCode();
    const { user } = await this.createAccount(
      {
        email,
        passwordHash: await bcrypt.hash(dto.password, 12),
        firstName: dto.firstName.trim(),
        lastName: dto.lastName.trim(),
        phoneNumber: normalizedPhone,
        emailVerified: false,
        verificationCodeHash: this.hashCode(code),
        verificationExpiresAt: this.expiresAt(),
      },
      dto.dairyName.trim(),
    );

    // Dispatch verification email via Brevo
    this.mailService
      .sendCode(email, code, 'verify')
      .catch((err: any) =>
        this.logger.error(
          `Async email dispatch failed for signup (${email}): ${err?.message || err}`,
        ),
      );

    return {
      message: 'Verification code sent to your email address',
      email: user.email,
      needsVerification: true,
    };
  }

  /**
   * Signs in with a Google ID token. A new email gets no account yet: needsSetup plus a short-lived
   * setupToken, and POST /auth/google/complete creates it when the setup page is submitted.
   * An existing account with that email is signed in (Google proved the owner) and remembered as linked.
   * needsSetup on an existing account: it was made by an older app and still has no mobile number.
   */
  async googleLogin(idToken: string) {
    const google = await this.verifyGoogleIdToken(idToken);
    const email = google.email.toLowerCase();
    const user = await this.users.findOne({ email });
    if (!user) {
      const firstName = google.given_name?.trim() || email.split('@')[0];
      const lastName = google.family_name?.trim() || '';
      return {
        needsSetup: true,
        setupToken: this.jwtService.sign(
          { purpose: GOOGLE_SETUP, email },
          { expiresIn: '30m' },
        ),
        user: { email, firstName, lastName },
      };
    }
    if (user.authProvider === 'email') {
      if (!user.emailVerified) {
        // Someone may have signed up with this email without owning it: the Google owner takes the
        // account, and the password that someone set stops working (Forgot password sets a new one).
        user.emailVerified = true;
        user.passwordHash = await bcrypt.hash(randomUUID(), 12);
        user.verificationCodeHash = undefined;
        user.verificationExpiresAt = undefined;
        user.authProvider = 'google';
      } else {
        user.authProvider = 'email+google';
      }
    }
    const distributor = await this.distributors.findOne({ user });
    if (!distributor) {
      throw new ForbiddenException(
        'Admin credentials cannot access the distributor application. Please use the Admin Panel.',
      );
    }
    if (!distributor.isActive || user.isActive === false) {
      throw new UnauthorizedException(
        'Your distributor account has been deactivated. Please contact support.',
      );
    }
    const restored = this.restore(user);
    await this.users.getEntityManager().flush();
    return { ...this.issueToken(user, distributor), needsSetup: !user.phoneNumber, restored };
  }

  /** POST /auth/google/complete: the setup page was submitted, so create user, dairy and trial now. */
  async completeGoogleSignup(dto: GoogleCompleteDto) {
    let email: string;
    try {
      const claims = this.jwtService.verify<{ purpose?: string; email?: string }>(
        dto.setupToken,
      );
      if (claims.purpose !== GOOGLE_SETUP || !claims.email) throw new Error();
      email = claims.email;
    } catch {
      throw new UnauthorizedException(
        'Sign-in expired. Please tap Continue with Google again.',
      );
    }
    // Submitted twice, or the account was made meanwhile: sign in to it, never make a second one.
    const existing = await this.users.findOne({ email });
    if (existing) {
      const distributor = await this.distributors.findOne({ user: existing });
      if (!distributor || !distributor.isActive || existing.isActive === false)
        throw new UnauthorizedException(
          'Your distributor account has been deactivated. Please contact support.',
        );
      return this.issueToken(existing, distributor);
    }
    const rawPhone = dto.phoneNumber.trim();
    if (!isPhoneNumber(rawPhone)) {
      throw new BadRequestException('Please enter a valid 10-15 digit mobile number');
    }
    if (
      await this.users.findOne({ phoneNumber: { $in: getPhoneSearchVariants(rawPhone) } })
    ) {
      throw new ConflictException(
        'This mobile number is already in use by another account',
      );
    }
    const { user, distributor } = await this.createAccount(
      {
        email,
        // No password: Continue with Google signs in; Forgot password can set one.
        passwordHash: await bcrypt.hash(randomUUID(), 12),
        firstName: dto.firstName.trim(),
        lastName: dto.lastName?.trim() ?? '',
        phoneNumber: normalizePhone(rawPhone),
        emailVerified: true,
        authProvider: 'google',
      },
      dto.dairyName.trim(),
    );
    return this.issueToken(user, distributor);
  }

  /** Asks Google to check the ID token's signature and expiry, then checks it was made for this app. */
  async verifyGoogleIdToken(idToken: string) {
    let claims: GoogleClaims;
    try {
      const res = await axios.get<GoogleClaims>(
        'https://oauth2.googleapis.com/tokeninfo',
        { params: { id_token: idToken }, timeout: 10000 },
      );
      claims = res.data;
    } catch {
      throw new UnauthorizedException('Google sign-in failed. Please try again.');
    }
    const clientIds = (
      process.env.GOOGLE_CLIENT_IDS ?? GOOGLE_WEB_CLIENT_ID
    ).split(',').map((id) => id.trim());
    if (
      !clientIds.includes(claims.aud) ||
      !['accounts.google.com', 'https://accounts.google.com'].includes(claims.iss) ||
      String(claims.email_verified) !== 'true' ||
      !claims.email
    ) {
      throw new UnauthorizedException('Google sign-in failed. Please try again.');
    }
    return claims;
  }

  /** Creates the user, its distributor and the free trial plan in one flush (one transaction). */
  private async createAccount(
    fields: Partial<User> & { email: string; passwordHash: string },
    dairyName: string,
  ) {
    const em = this.users.getEntityManager();
    const user = this.users.create({
      uid: randomUUID(),
      role: UserRole.DISTRIBUTOR,
      isActive: true,
      ...fields,
      name: `${fields.firstName ?? ''} ${fields.lastName ?? ''}`.trim(),
    } as User);
    const distributor = this.distributors.create({
      did: randomUUID(),
      dairyName,
      user,
      isActive: true,
    });
    // Every distributor starts on the free trial with its messages.
    const plan = em.create(DistributorPlan, {
      pid: randomUUID(),
      distributor,
      trialStartedAt: new Date(),
      messagesLeft: currentPlanCatalog().trial.messages,
      messagesUsed: 0,
    });
    em.persist([user, distributor, plan]);
    await em.flush();
    return { user, distributor };
  }

  /** Checks email (or phone) and password, and returns a distributor token. */
  async login(dto: LoginDto) {
    const rawIdentifier = (dto.email ?? '').trim();
    if (!rawIdentifier) {
      throw new BadRequestException(
        'Email address or mobile number is required',
      );
    }

    let user: User | null = null;
    const isEmailInput = rawIdentifier.includes('@');

    if (isEmailInput) {
      const email = rawIdentifier.toLowerCase();
      if (!isValidEmail(email)) {
        throw new BadRequestException('Please enter a valid email address');
      }
      user = await this.users.findOne({ email });
      if (!user) {
        throw new UnauthorizedException('No account found with this email');
      }
    } else if (isPhoneNumber(rawIdentifier)) {
      const variants = getPhoneSearchVariants(rawIdentifier);
      user = await this.users.findOne({
        phoneNumber: { $in: variants },
      });
      if (!user) {
        throw new UnauthorizedException(
          'No account found with this mobile number',
        );
      }
    } else {
      throw new BadRequestException(
        'Please enter a valid email address or 10-digit mobile number',
      );
    }

    if (!user || !(await bcrypt.compare(dto.password, user.passwordHash))) {
      // A Google-made account has no password the owner knows.
      throw new UnauthorizedException(
        user?.authProvider === 'google'
          ? 'This account uses Google sign-in. Tap Continue with Google.'
          : 'Invalid credentials',
      );
    }

    // Also for mobile-number logins: otherwise an unverified signup (anyone's email) could sign in.
    // The app opens the code screen for the email message, so a phone login is told to use the email.
    if (!user.emailVerified) {
      throw new UnauthorizedException(
        isEmailInput
          ? 'Please verify your email before logging in'
          : 'Your email is not verified yet. Sign in with your email address to get the code.',
      );
    }

    // Lookup distributor record
    const distributor = await this.distributors.findOne({ user });
    if (!distributor) {
      if (user.role === UserRole.ADMIN || user.role === UserRole.SUPER_ADMIN) {
        throw new ForbiddenException(
          'Admin credentials cannot access the distributor application. Please use the Admin Panel.',
        );
      }
      throw new UnauthorizedException('Distributor account is not configured');
    }

    if (!distributor.isActive || user.isActive === false) {
      throw new UnauthorizedException(
        'Your distributor account has been deactivated. Please contact support.',
      );
    }

    const restored = this.restore(user);
    if (restored) await this.users.getEntityManager().flush();
    return { ...this.issueToken(user, distributor), restored };
  }

  /** Signing in to an account deleted in the app makes it active again. True if it was deleted. */
  private restore(user: User): boolean {
    if (!user.deletedAt) return false;
    user.deletedAt = undefined;
    return true;
  }

  /** DELETE /auth/account: soft delete; all data is kept, and signing in again restores it. */
  async deleteAccount(uid: string) {
    const user = await this.users.findOne({ uid });
    if (!user) throw new UnauthorizedException('User account not found');
    user.deletedAt = new Date();
    await this.users.getEntityManager().flush();
    return { message: 'Account deleted' };
  }

  /** Login for admin accounts only. */
  async adminLogin(dto: LoginDto) {
    const rawIdentifier = (dto.email ?? '').trim();
    if (!rawIdentifier) {
      throw new BadRequestException('Email address is required');
    }

    let user: User | null = null;
    const isEmailInput = rawIdentifier.includes('@');

    if (isEmailInput) {
      const email = rawIdentifier.toLowerCase();
      if (!isValidEmail(email)) {
        throw new BadRequestException('Please enter a valid email address');
      }
      user = await this.users.findOne({ email });
    } else if (isPhoneNumber(rawIdentifier)) {
      const variants = getPhoneSearchVariants(rawIdentifier);
      user = await this.users.findOne({
        phoneNumber: { $in: variants },
      });
    }

    const passwordMatches =
      user && (await bcrypt.compare(dto.password, user.passwordHash));

    if (!user || !passwordMatches) {
      throw new UnauthorizedException(
        'Invalid email or password. Please try again.',
      );
    }

    // Role check: Only ADMIN, SUPER_ADMIN, or authorized platform owners allowed
    const role = (user.role || '').toLowerCase();
    const authorizedOwners = [
      'hareshsambad426@gmail.com',
      'yashpatoliya14@gmail.com',
    ];
    const isAuthorizedOwner = authorizedOwners.includes(
      (user.email || '').toLowerCase(),
    );

    if (
      role !== UserRole.ADMIN &&
      role !== UserRole.SUPER_ADMIN &&
      !isAuthorizedOwner
    ) {
      throw new ForbiddenException(
        'Access denied. This application is restricted to authorized administrators.',
      );
    }

    if (user.isActive === false) {
      throw new ForbiddenException(
        'Your administrator account has been deactivated. Please contact support.',
      );
    }

    return this.issueAdminToken(user);
  }

  /** Marks the email verified if the code matches and has not expired. */
  async verifyEmail(dto: VerifyEmailDto) {
    const rawEmail = dto.email?.trim() ?? '';
    const email = rawEmail.toLowerCase();
    if (!isValidEmail(email)) {
      throw new BadRequestException('Please enter a valid email address');
    }

    const user = await this.users.findOne({ email });
    if (
      !user ||
      !user.verificationCodeHash ||
      !user.verificationExpiresAt ||
      user.verificationExpiresAt < new Date() ||
      user.verificationCodeHash !== this.hashCode(dto.code)
    ) {
      if (user?.verificationCodeHash && this.otpFailed(`verify:${email}`)) {
        user.verificationCodeHash = undefined;
        await this.users.getEntityManager().flush();
      }
      throw new UnauthorizedException('Invalid or expired verification code');
    }
    this.otpFailures.delete(`verify:${email}`);

    user.emailVerified = true;
    user.verificationCodeHash = undefined;
    user.verificationExpiresAt = undefined;
    await this.users.getEntityManager().flush();
    const distributor = await this.distributors.findOne({ user });
    if (!distributor)
      throw new UnauthorizedException('Distributor account is not configured');
    if (!distributor.isActive || user.isActive === false) {
      throw new UnauthorizedException(
        'Your distributor account has been deactivated. Please contact support.',
      );
    }
    return this.issueToken(user, distributor);
  }

  /** Sends a fresh verification code. */
  async resendVerification(dto: ResendVerificationDto) {
    const rawEmail = dto.email?.trim() ?? '';
    const email = rawEmail.toLowerCase();
    if (!isValidEmail(email)) {
      throw new BadRequestException('Please enter a valid email address');
    }

    const user = await this.users.findOne({ email });
    if (!user || user.emailVerified) {
      return { message: 'If the account needs verification, a code was sent' };
    }
    const code = this.createCode();
    user.verificationCodeHash = this.hashCode(code);
    user.verificationExpiresAt = this.expiresAt();
    await this.users.getEntityManager().flush();
    // Asynchronous fire-and-forget OTP email dispatch so HTTP returns immediately
    this.mailService
      .sendCode(email, code, 'verify')
      .catch((err: any) =>
        this.logger.error(
          `Async email dispatch failed for resendVerification (${email}): ${err?.message || err}`,
        ),
      );
    return { message: 'Verification code sent to your email' };
  }

  /** Emails a password reset code. */
  async forgotPassword(dto: ForgotPasswordDto) {
    const rawEmail = dto.email?.trim() ?? '';
    const email = rawEmail.toLowerCase();
    if (!isValidEmail(email)) {
      throw new BadRequestException('Please enter a valid email address');
    }

    const user = await this.users.findOne({ email });
    if (!user) {
      throw new BadRequestException('No account found with this email address');
    }

    const code = this.createCode();
    user.resetCodeHash = this.hashCode(code);
    user.resetExpiresAt = this.expiresAt();
    await this.users.getEntityManager().flush();

    // Asynchronous fire-and-forget OTP email dispatch so response returns immediately
    this.mailService
      .sendCode(email, code, 'reset')
      .catch((err: any) =>
        this.logger.error(
          `Async email dispatch failed for forgotPassword (${email}): ${err?.message || err}`,
        ),
      );

    return { message: 'Reset code sent to your email address' };
  }

  /** Sets a new password when the reset code matches. */
  async resetPassword(dto: ResetPasswordDto) {
    const rawEmail = dto.email?.trim() ?? '';
    const email = rawEmail.toLowerCase();
    if (!isValidEmail(email)) {
      throw new BadRequestException('Please enter a valid email address');
    }

    const user = await this.users.findOne({ email });
    if (
      !user ||
      !user.resetCodeHash ||
      !user.resetExpiresAt ||
      user.resetExpiresAt < new Date() ||
      user.resetCodeHash !== this.hashCode((dto.code ?? '').trim())
    ) {
      if (user?.resetCodeHash && this.otpFailed(`reset:${email}`)) {
        user.resetCodeHash = undefined;
        await this.users.getEntityManager().flush();
      }
      throw new UnauthorizedException('Invalid or expired reset code');
    }
    this.otpFailures.delete(`reset:${email}`);
    user.passwordHash = await bcrypt.hash(dto.newPassword, 12);
    // A Google account now has a password too.
    if (user.authProvider === 'google') user.authProvider = 'email+google';
    user.resetCodeHash = undefined;
    user.resetExpiresAt = undefined;
    await this.users.getEntityManager().flush();
    return { message: 'Password reset successfully' };
  }

  /** Profile, dairy and plan of a user. */
  async profile(uid: string) {
    const user = await this.users.findOne({ uid });
    if (!user) throw new UnauthorizedException('User account not found');
    if (user.isActive === false) {
      throw new UnauthorizedException(
        'Your account has been deactivated. Please contact support.',
      );
    }
    const distributor = await this.distributors.findOne(dairyOf(uid));
    if (distributor && distributor.isActive === false) {
      throw new UnauthorizedException(
        'Your distributor account has been deactivated. Please contact support.',
      );
    }
    return {
      id: user.uid,
      name: `${user.firstName} ${user.lastName}`.trim(),
      firstName: user.firstName,
      lastName: user.lastName,
      email: user.email,
      phoneNumber: user.phoneNumber ?? '',
      role: user.role,
      dairyName:
        distributor?.dairyName ||
        (user.role === UserRole.ADMIN || user.role === UserRole.SUPER_ADMIN
          ? 'Milk Admin Platform'
          : 'Dairy Desk'),
    };
  }

  /** Updates profile fields; phone numbers must stay unique. */
  async updateProfile(uid: string, dto: UpdateProfileDto) {
    const user = await this.users.findOne({ uid });
    if (!user) throw new UnauthorizedException('User account not found');
    if (user.isActive === false) {
      throw new UnauthorizedException(
        'Your account has been deactivated. Please contact support.',
      );
    }
    const distributor = await this.distributors.findOne(dairyOf(uid));
    if (!distributor) {
      throw new UnauthorizedException('Distributor account is not configured');
    }
    if (distributor.isActive === false) {
      throw new UnauthorizedException(
        'Your distributor account has been deactivated. Please contact support.',
      );
    }

    if (dto.firstName !== undefined) {
      user.firstName = dto.firstName.trim();
    }
    if (dto.lastName !== undefined) {
      user.lastName = dto.lastName.trim();
    }
    if (dto.firstName !== undefined || dto.lastName !== undefined) {
      user.name = `${user.firstName} ${user.lastName}`.trim();
    }
    if (dto.phoneNumber !== undefined) {
      const rawPhone = dto.phoneNumber.trim();
      if (rawPhone.length > 0) {
        if (!isPhoneNumber(rawPhone)) {
          throw new BadRequestException(
            'Please enter a valid 10-15 digit mobile number',
          );
        }
        const normalized = normalizePhone(rawPhone);
        const existing = await this.users.findOne({
          phoneNumber: { $in: getPhoneSearchVariants(rawPhone) },
          uid: { $ne: uid },
        });
        if (existing) {
          throw new ConflictException(
            'This mobile number is already in use by another account',
          );
        }
        user.phoneNumber = normalized;
      } else {
        user.phoneNumber = undefined;
      }
    }
    if (dto.dairyName !== undefined && dto.dairyName.trim().length > 0) {
      distributor.dairyName = dto.dairyName.trim();
    }

    await this.users.getEntityManager().flush();

    return {
      id: user.uid,
      name: `${user.firstName} ${user.lastName}`.trim(),
      firstName: user.firstName,
      lastName: user.lastName,
      email: user.email,
      phoneNumber: user.phoneNumber ?? null,
      dairyName: distributor.dairyName,
    };
  }

  /** Changes the password after checking the current one. */
  async changePassword(uid: string, dto: ChangePasswordDto) {
    const user = await this.users.findOne({ uid });
    if (!user || user.isActive === false) {
      throw new UnauthorizedException(
        'Your account has been deactivated. Please contact support.',
      );
    }
    if (!(await bcrypt.compare(dto.currentPassword, user.passwordHash))) {
      throw new UnauthorizedException('Current password is incorrect');
    }
    user.passwordHash = await bcrypt.hash(dto.newPassword, 12);
    await this.users.getEntityManager().flush();
    return { message: 'Password changed successfully' };
  }

  /** Signs a distributor JWT and builds the login response. */
  private issueToken(user: User, distributor: Distributor) {
    const payload = {
      sub: user.uid,
      did: distributor.did,
      email: user.email,
      role: user.role,
    };
    const signedToken = this.jwtService.sign(payload);
    return {
      accessToken: signedToken,
      access_token: signedToken,
      expiresIn: 2592000,
      user: {
        id: user.uid,
        email: user.email,
        role: user.role,
        firstName: user.firstName,
        lastName: user.lastName,
        phoneNumber: user.phoneNumber ?? null,
        dairyName: distributor.dairyName,
      },
    };
  }

  /** Signs an admin JWT and builds the login response. */
  private issueAdminToken(user: User) {
    const payload = {
      sub: user.uid,
      email: user.email,
      role: user.role,
    };
    return {
      accessToken: this.jwtService.sign(payload),
      expiresIn: 2592000,
      user: {
        id: user.uid,
        email: user.email,
        firstName: user.firstName,
        lastName: user.lastName,
        name: user.name || `${user.firstName} ${user.lastName}`.trim(),
        role: user.role,
        phoneNumber: user.phoneNumber ?? null,
        dairyName: 'Milk Admin Platform',
      },
    };
  }

  /** Counts a wrong guess; true once the limit is hit (and resets the count for the next code). */
  private otpFailed(key: string): boolean {
    const n = (this.otpFailures.get(key) ?? 0) + 1;
    if (n >= AuthService.MAX_OTP_ATTEMPTS) {
      this.otpFailures.delete(key);
      return true;
    }
    this.otpFailures.set(key, n);
    return false;
  }

  /** Random numeric code for email verification or reset. */
  private createCode() {
    return randomInt(100000, 1000000).toString();
  }

  /** SHA-256 of a code; only the hash is stored. */
  private hashCode(code: string) {
    return createHash('sha256').update(code).digest('hex');
  }

  /** Expiry time for a new email code. */
  private expiresAt() {
    return new Date(Date.now() + 15 * 60 * 1000);
  }
}
