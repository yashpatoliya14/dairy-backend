import { IsOptional, IsString } from 'class-validator';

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
