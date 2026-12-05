import { IsEmail, IsString, Length } from 'class-validator';

/** Email address and one-time code used to verify an account. */
export class VerifyEmailDto {
  @IsEmail()
  email!: string;

  @IsString()
  @Length(6, 6)
  code!: string;
}
