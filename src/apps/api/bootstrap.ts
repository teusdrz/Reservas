import { type INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { type NestExpressApplication } from '@nestjs/platform-express';
import { Logger } from 'nestjs-pino';
import { APP_CONFIG, type AppConfig } from '../../config/app-config';
import { createBootstrapLogger } from '../../shared/infrastructure/observability/logger';
import { HttpExceptionFilter } from '../../shared/infrastructure/http/http-exception.filter';
import { httpMetricsMiddleware } from '../../shared/infrastructure/http/http-metrics.middleware';
import { createValidationPipe } from '../../shared/infrastructure/http/validation.pipe';
import { MetricsRegistry } from '../../shared/infrastructure/observability/metrics.registry';
import { ApiModule } from './api.module';

/**
 * Monta a aplicação HTTP (sem dar listen). `configureApiApplication` é reutilizado
 * pelos testes de contrato HTTP, garantindo que testem o mesmo pipeline de produção.
 */
export async function createApiApplication(config: AppConfig): Promise<NestExpressApplication> {
  const app = await NestFactory.create<NestExpressApplication>(ApiModule, {
    bodyParser: false,
    logger: createBootstrapLogger(config),
  });
  configureApiApplication(app);
  return app;
}

export function configureApiApplication(app: INestApplication): void {
  const express = app as NestExpressApplication;
  const config = app.get<AppConfig>(APP_CONFIG);

  express.useLogger(app.get(Logger));
  express.disable('x-powered-by');
  // Atrás do nginx: confia apenas em proxies de rede privada para X-Forwarded-*.
  express.set('trust proxy', 'loopback, uniquelocal');
  express.useBodyParser('json', { limit: config.http.bodyLimit, strict: true });
  express.use(httpMetricsMiddleware(app.get(MetricsRegistry)));
  app.useGlobalPipes(createValidationPipe());
  app.useGlobalFilters(app.get(HttpExceptionFilter));
  app.enableShutdownHooks();
}
