import { IsEmail } from 'class-validator';

/** Email address used to request a password-reset code. */
export class ForgotPasswordDto {
  @IsEmail()
  email!: string;
}
