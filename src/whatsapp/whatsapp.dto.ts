import {
  ArrayMaxSize,
  IsBoolean,
  IsArray,
  IsIn,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';

const phonePattern = /^[+]?[1-9]\d{7,14}$/;

/** Body of POST /whatsapp/send-text.
 */
export class SendTextMessageRequest {
  @IsString()
  @Matches(phonePattern)
  to!: string;

  @IsString()
  message!: string;
}

/** Body of POST /whatsapp/send-template.
 */
export class SendTemplateMessageRequest {
  @IsString()
  @Matches(phonePattern)
  to!: string;

  @IsString()
  templateName!: string;

  @IsOptional()
  @IsString()
  languageCode?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  bodyParameters?: string[];
}

/** One day's milk in a weekly or bi-weekly bill.
 */
export class BillDayRequest {
  @IsString()
  @Matches(/^[\d\- /.A-Za-z]{1,12}$/)
  date!: string;

  @IsNumber()
  liters!: number;

  @IsNumber()
  amount!: number;
}

/** Body of POST /whatsapp/send-bill.
 */
export class SendBillMessageRequest {
  @IsString()
  @Matches(phonePattern)
  to!: string;

  @IsString()
  customerName!: string;

  @ValidateIf((dto: SendBillMessageRequest) => dto.type !== 'monthly')
  @IsNumber()
  liters?: number;

  @IsNumber()
  ratePerLiter!: number;

  @IsOptional()
  @IsIn(['daily', 'weekly', 'biweekly', 'monthly'])
  type?: 'daily' | 'weekly' | 'biweekly' | 'monthly';

  /** Set by the app (v1.1.12+): sends the localized milk_* templates in this language. */
  @IsOptional()
  @IsIn(['en', 'hi', 'gu'])
  language?: 'en' | 'hi' | 'gu';

  @IsOptional()
  @IsString()
  periodFrom?: string;

  @IsOptional()
  @IsString()
  periodTo?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(31)
  @ValidateNested({ each: true })
  @Type(() => BillDayRequest)
  days?: BillDayRequest[];

  @ValidateIf((dto: SendBillMessageRequest) => dto.type === 'monthly')
  @IsNumber()
  totalLiters!: number;

  @IsOptional()
  @IsString()
  monthName?: string;

  @IsOptional()
  @IsNumber()
  totalDays?: number;

  @IsOptional()
  @IsNumber()
  monthlyAmount?: number;

  @IsOptional()
  @IsNumber()
  totalAmount?: number;

  @IsOptional()
  @IsString()
  date?: string;

  @IsOptional()
  @IsString()
  deliverySession?: string;

  @IsOptional()
  @IsNumber()
  previousDue?: number;

  @IsOptional()
  @IsNumber()
  monthToDateBill?: number;

  @IsOptional()
  @IsNumber()
  advanceCredit?: number;

  @IsOptional()
  @IsNumber()
  paidAmount?: number;

  @IsOptional()
  @IsNumber()
  netPayable?: number;

  @IsOptional()
  @IsString()
  notes?: string;

  @IsOptional()
  @IsString()
  distributorName?: string;

  @IsOptional()
  @IsString()
  distributorPhone?: string;

  @IsOptional()
  @IsBoolean()
  useTemplate?: boolean;

  @IsOptional()
  @IsString()
  templateName?: string;

  @IsOptional()
  @IsString()
  languageCode?: string;
}

/** One recipient of a bulk send.
 */
export class BulkCustomerRequest {
  @IsString()
  @Matches(phonePattern)
  phone!: string;

  @IsString()
  name!: string;
}

/** Body of POST /whatsapp/send-bulk.
 */
export class BulkTemplateMessageDto {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => BulkCustomerRequest)
  customers!: BulkCustomerRequest[];

  @IsString()
  templateName!: string;

  @IsOptional()
  @IsString()
  languageCode?: string;
}

/** Body of POST /whatsapp/daily-message-status.
 */
export class UpdateDailyMessageStatusDto {
  @IsString()
  @IsNotEmpty()
  customerId!: string;

  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'Date must be YYYY-MM-DD' })
  date!: string;

  @IsString()
  @IsIn(['not_sent', 'pending', 'opened_in_whatsapp', 'sent', 'failed'])
  status!: 'not_sent' | 'pending' | 'opened_in_whatsapp' | 'sent' | 'failed';

  @IsOptional()
  @IsString()
  messageContent?: string;

  @IsOptional()
  @IsString()
  providerMessageId?: string;

  @IsOptional()
  @IsString()
  errorMessage?: string;
}

/** Body of POST /whatsapp/send-daily-entry.
 */
export class SendDailyEntryDto {
  @IsString()
  @IsNotEmpty()
  customerId!: string;

  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'Date must be YYYY-MM-DD' })
  date!: string;

  @IsOptional()
  @IsString()
  message?: string;

  /** App language (v1.1.20+): sends the localized milk_daily_bill_* template. */
  @IsOptional()
  @IsIn(['en', 'hi', 'gu'])
  language?: 'en' | 'hi' | 'gu';
}

/** Body of POST /whatsapp/send-daily-entry-bulk.
 */
export class SendDailyEntryBulkDto {
  @IsArray()
  @IsString({ each: true })
  customerIds!: string[];

  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'Date must be YYYY-MM-DD' })
  date!: string;

  /** App language (v1.1.20+): sends the localized milk_daily_bill_* template. */
  @IsOptional()
  @IsIn(['en', 'hi', 'gu'])
  language?: 'en' | 'hi' | 'gu';
}
