import { IsEmail } from 'class-validator';

/** Email address to which a new verification code should be sent. */
export class ResendVerificationDto {
  @IsEmail()
  email!: string;
}
