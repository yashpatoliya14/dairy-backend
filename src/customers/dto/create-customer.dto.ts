import {
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  IsNotEmpty,
  Min,
} from 'class-validator';
import { IsCustomerPhoneNumber } from './customer-phone.validator.js';

/** Body of POST /customers. */
export class CreateCustomerDto {
  @IsString()
  @IsNotEmpty()
  name!: string;

  @IsOptional()
  @IsNumber()
  @Min(0)
  liters!: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  price!: number;

  /** Optional: some customers have no mobile (their bill is shown in person). */
  @IsOptional()
  @IsString()
  @IsCustomerPhoneNumber()
  phoneNumber?: string;

  @IsIn(['sms', 'whatsapp'])
  notificationChannel!: 'sms' | 'whatsapp';
}
