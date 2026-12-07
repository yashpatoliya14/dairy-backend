// Root Nest module: wires config, the database and all feature modules.
import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { MikroOrmModule } from '@mikro-orm/nestjs';
import { PostgreSqlDriver } from '@mikro-orm/postgresql';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { Customer } from './entities/customer.entity.js';
import { Distributor } from './entities/distributor.entity.js';
import { DistributorPlan } from './entities/distributor-plan.entity.js';
import { Settings } from './entities/settings.entity.js';
import { User } from './entities/user.entity.js';
import { MilkEntry } from './entities/milk-entry.entity.js';
import { MessageLog } from './entities/message-log.entity.js';
import { PaymentEntry } from './entities/payment-entry.entity.js';
import { PlanPayment } from './entities/plan-payment.entity.js';
import { CustomersModule } from './customers/customers.module.js';
import { AdminModule } from './admin/admin.module.js';
import { DistributorsModule } from './distributors/distributors.module.js';
import { SettingsModule } from './settings/settings.module.js';
import { UsersModule } from './users/users.module.js';
import { AuthModule } from './auth/auth.module.js';
import { WhatsAppModule } from './whatsapp/whatsapp.module.js';
import { PaymentsModule } from './payments/payments.module.js';
import { PlansModule } from './plans/plans.module.js';

/** Root module: config, database and every feature module. */
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
    }),
    MikroOrmModule.forRootAsync({
      driver: PostgreSqlDriver,
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => ({
        clientUrl: configService.getOrThrow<string>('DATABASE_URL'),
        schema: 'public',
        entities: [
          User,
          Distributor,
          Customer,
          Settings,
          MilkEntry,
          MessageLog,
          PaymentEntry,
          DistributorPlan,
          PlanPayment,
        ],
        // A new connection to the database (Singapore) costs ~5 round trips: keep a few open between
        // requests instead of pg's default of closing every idle one after 10 s.
        pool: { min: 2, max: 10, idleTimeoutMillis: 5 * 60_000 },
        driverOptions: {
          ssl: { rejectUnauthorized: false },
          keepAlive: true, // detect dead idle connections instead of hanging on them
        },
      }),
    }),
    PlansModule,
    UsersModule,
    AuthModule,
    DistributorsModule,
    AdminModule,
    CustomersModule,
    SettingsModule,
    WhatsAppModule,
    PaymentsModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
