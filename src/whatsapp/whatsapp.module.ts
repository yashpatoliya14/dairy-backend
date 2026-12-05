// WhatsApp module: Cloud API client, message logs and webhook.
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { MikroOrmModule } from '@mikro-orm/nestjs';
import { AuthModule } from '../auth/auth.module.js';
import { DistributorsModule } from '../distributors/distributors.module.js';
import { WhatsAppService } from './whatsapp.service.js';
import { WhatsAppController } from './whatsapp.controller.js';
import { MessageLog } from '../entities/message-log.entity.js';
import { Customer } from '../entities/customer.entity.js';
import { MilkEntry } from '../entities/milk-entry.entity.js';
import { Distributor } from '../entities/distributor.entity.js';
import { User } from '../entities/user.entity.js';

/** WhatsApp Cloud API sends, message logs and the webhook.
 */
@Module({
  imports: [
    ConfigModule,
    AuthModule,
    DistributorsModule,
    MikroOrmModule.forFeature([
      MessageLog,
      Customer,
      MilkEntry,
      Distributor,
      User,
    ]),
  ],
  controllers: [WhatsAppController],
  providers: [WhatsAppService],
  exports: [WhatsAppService],
})
export class WhatsAppModule {}
