import { IsNumber, Min } from 'class-validator';

/** Body of POST /customers/:id/entries/notify.
 */
export class SendWhatsAppDto {
  @IsNumber()
  @Min(0)
  liters!: number;

  @IsNumber()
  @Min(0)
  price!: number;
}
