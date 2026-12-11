import { IsNotEmpty, IsOptional, IsString } from 'class-validator';

/** The ID token the app got from Google sign-in. */
export class GoogleLoginDto {
  @IsString()
  @IsNotEmpty()
  idToken!: string;
}

/** The setup page of a new Google account: creates the account only now. */
export class GoogleCompleteDto {
  /** setupToken from POST /auth/google (holds the Google-verified email). */
  @IsString()
  @IsNotEmpty()
  setupToken!: string;

  @IsString()
  @IsNotEmpty()
  firstName!: string;

  @IsOptional()
  @IsString()
  lastName?: string;

  @IsString()
  @IsNotEmpty()
  dairyName!: string;

  @IsString()
  @IsNotEmpty()
  phoneNumber!: string;
}
