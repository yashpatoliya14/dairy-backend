import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { ValidationPipe } from '@nestjs/common';
import { RequestLoggingMiddleware } from './utils/request-logging.middleware.js';
import { runMigration } from './migrations/run-migration.js';
import express from 'express';
import compression from 'compression';

/** Sets up and starts the HTTP server.
 */
async function bootstrap() {
  try {
    await runMigration();
  } catch (err) {
    console.error('[Migration] Auto-migration warning:', err);
  }

  const app = await NestFactory.create(AppModule);
  warnOnWeakJwtSecret();
  // gzip JSON responses: customer lists shrink ~5-10x over mobile data
  app.use(compression());
  // Keep the exact bytes for the Razorpay and WhatsApp webhooks: their signatures are over the raw body.
  const verify = (req: { url?: string }, _res: unknown, buf: Buffer) => {
    if (
      req.url?.startsWith('/api/razorpay-webhook') ||
      req.url?.startsWith('/whatsapp/webhook')
    ) {
      (req as { rawBody?: Buffer }).rawBody = buf;
    }
  };
  // Card photos are large; everything else (QR image up to 3 MB as base64) fits in 10 MB.
  app.use('/customers/scan-cards', express.json({ limit: '50mb' }));
  app.use(express.json({ limit: '10mb', verify }));
  app.use(express.urlencoded({ limit: '1mb', extended: true }));
  const requestLogger = new RequestLoggingMiddleware();
  app.use(requestLogger.use.bind(requestLogger));
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  app.enableCors({
    origin: true,
    credentials: true,
  });
  await app.listen(process.env.PORT ?? 3000, '0.0.0.0');
}
/** Tokens signed with a known secret can be forged by anyone (including admin tokens). */
function warnOnWeakJwtSecret() {
  const secret = process.env.JWT_SECRET ?? '';
  if (
    !secret ||
    secret === 'development-only-change-me' ||
    secret.length < 32
  ) {
    console.error(
      '[SECURITY] JWT_SECRET is missing, the public default, or shorter than 32 characters. ' +
        "Set a long random JWT_SECRET in this server's .env (e.g. `openssl rand -hex 48`).",
    );
  }
}

await bootstrap();
