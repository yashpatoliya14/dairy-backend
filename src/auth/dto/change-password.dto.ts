import { IsString, Matches, MinLength } from 'class-validator';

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
