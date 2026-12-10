import { IsNotEmpty, IsString } from 'class-validator';

/** The ID token the app got from Google sign-in. */
export class GoogleLoginDto {
  @IsString()
  @IsNotEmpty()
  idToken!: string;
}
