import 'reflect-metadata';
import { Logger as NestLogger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Logger } from 'nestjs-pino';
import { loadConfig } from '../../config/app-config';
import { createBootstrapLogger } from '../../shared/infrastructure/observability/logger';
import { shutdownTelemetry } from '../../shared/infrastructure/observability/telemetry-handle';
import { WorkerModule } from './worker.module';

async function bootstrap(): Promise<void> {
  const config = loadConfig(); // fail-fast antes de abrir qualquer conexão
  const app = await NestFactory.createApplicationContext(WorkerModule, {
    logger: createBootstrapLogger(config),
  });
  app.useLogger(app.get(Logger));
  app.enableShutdownHooks();
  await app.init();

  const logger = new NestLogger('Bootstrap');
  config.warnings.forEach((warning) => logger.warn(warning));
  logger.log({
    msg: 'worker started',
    instance: config.instanceId,
    payment: {
      minLatencyMs: config.payment.minLatencyMs,
      maxLatencyMs: config.payment.maxLatencyMs,
      declineRate: config.payment.declineRate,
      transientErrorRate: config.payment.transientErrorRate,
      retryDelaysMs: config.payment.retryDelaysMs,
    },
    holdTtlSeconds: config.reservation.holdTtlSeconds,
  });
}

bootstrap().catch(async (error: unknown) => {
  new NestLogger('Bootstrap').error({ msg: 'worker failed to start', err: error });
  await shutdownTelemetry().catch(() => undefined);
  process.exit(1);
});
