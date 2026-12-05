import { IsNotEmpty, IsString, MinLength } from 'class-validator';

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
