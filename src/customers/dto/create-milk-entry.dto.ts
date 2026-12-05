import {
  IsDateString,
  IsIn,
  IsNumber,
  IsOptional,
  IsUUID,
  Min,
} from 'class-validator';

/** Body of POST /customers/:id/entries.
 */
export class CreateMilkEntryDto {
  @IsDateString()
  entryDate!: string;

  @IsNumber()
  @Min(0)
  liters!: number;

  @IsNumber()
  @Min(0)
  price!: number;

  @IsOptional()
  @IsIn(['add', 'replace'])
  mode?: 'add' | 'replace';

  /** Client-made ID; a retried request with the same ID is applied only once. */
  @IsOptional()
  @IsUUID()
  requestId?: string;
}
