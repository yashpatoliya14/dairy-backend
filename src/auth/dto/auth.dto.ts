import {
  IsEmail,
  IsNotEmpty,
  IsOptional,
  IsString,
  Length,
  Matches,
  MinLength,
} from 'class-validator';

/** Credentials accepted when signing in with an email address or mobile number. */
export class LoginDto {
  /**
   * Accepts either an email address or a mobile phone number.
   */
  @IsString()
  @IsNotEmpty({ message: 'Email or mobile number is required' })
  email!: string;

  @IsString()
  @MinLength(1, { message: 'Password is required' })
  password!: string;
}

/** Account and dairy details required to create a new account. */
export class SignupDto {
  @IsString()
  @IsNotEmpty()
  firstName!: string;

  @IsString()
  @IsNotEmpty()
  lastName!: string;

  @IsEmail()
  email!: string;

  @IsString()
  @MinLength(6)
  @Matches(/^(?=.*\d)(?=.*[^A-Za-z0-9]).+$/, {
    message:
      'Password must contain at least one number and one special character',
  })
  password!: string;

  @IsString()
  @IsNotEmpty()
  dairyName!: string;

  @IsOptional()
  @IsString()
  phoneNumber?: string;
}

/** Email address and one-time code used to verify an account. */
export class VerifyEmailDto {
  @IsEmail()
  email!: string;

  @IsString()
  @Length(6, 6)
  code!: string;
}

/** Email address to which a new verification code should be sent. */
export class ResendVerificationDto {
  @IsEmail()
  email!: string;
}

/** Email address used to request a password-reset code. */
export class ForgotPasswordDto {
  @IsEmail()
  email!: string;
}

/** Email, reset code, and replacement password for a password reset. */
export class ResetPasswordDto {
  @IsEmail()
  email!: string;

  @IsString()
  @Length(6, 6)
  code!: string;

  @IsString()
  @MinLength(6)
  @Matches(/^(?=.*\d)(?=.*[^A-Za-z0-9]).+$/, {
    message:
      'Password must contain at least one number and one special character',
  })
  newPassword!: string;
}

/** Current and replacement passwords for an authenticated password change. */
export class ChangePasswordDto {
  @IsString()
  currentPassword!: string;

  @IsString()
  @MinLength(6)
  @Matches(/^(?=.*\d)(?=.*[^A-Za-z0-9]).+$/, {
    message:
      'Password must contain at least one number and one special character',
  })
  newPassword!: string;
}

/** Optional profile fields that can be changed without replacing the full profile. */
export class UpdateProfileDto {
  @IsOptional()
  @IsString()
  firstName?: string;

  @IsOptional()
  @IsString()
  lastName?: string;

  @IsOptional()
  @IsString()
  phoneNumber?: string;

  @IsOptional()
  @IsString()
  dairyName?: string;
}
