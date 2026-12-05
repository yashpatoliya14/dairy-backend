import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

/** Body of POST /customers/scan-cards.
 */
export class ScanCardsDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @IsString({ each: true })
  // A 1920 px JPEG is about 1–2 MB as base64.
  @MaxLength(8_000_000, { each: true })
  images!: string[];

  @IsOptional()
  @IsString()
  @MaxLength(200)
  apiKey?: string;
}
