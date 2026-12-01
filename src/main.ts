import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { ValidationPipe } from '@nestjs/common';
import { RequestLoggingMiddleware } from './common/request-logging.middleware.js';
import { runMigration } from './migrations/run-migration.js';
import express from 'express';
import compression from 'compression';

async function bootstrap() {
  try {
    await runMigration();
  } catch (err) {
    console.error('[Migration] Auto-migration warning:', err);
  }

  const app = await NestFactory.create(AppModule);
  // gzip JSON responses: customer lists shrink ~5-10x over mobile data
  app.use(compression());
  // Keep the exact bytes for the Razorpay webhook: its signature is over the raw body.
  app.use(
    express.json({
      limit: '50mb',
      verify: (req, _res, buf) => {
        if (req.url?.startsWith('/api/razorpay-webhook')) (req as { rawBody?: Buffer }).rawBody = buf;
      },
    }),
  );
  app.use(express.urlencoded({ limit: '50mb', extended: true }));
  const requestLogger = new RequestLoggingMiddleware();
  app.use(requestLogger.use.bind(requestLogger));
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  app.enableCors({
    origin: true,
    credentials: true,
  });
  await app.listen(process.env.PORT ?? 3000, '0.0.0.0');
}
await bootstrap();
