import { Global, Module } from '@nestjs/common';
import { LoggerModule } from 'nestjs-pino';
import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { APP_CONFIG, type AppConfig } from '../../config/app-config';
import { ConfigModule } from '../../config/config.module';
import { BusinessTelemetry } from '../application/business-telemetry';
import { MathRandomSource, RandomSource } from '../application/random';
import { Clock, SystemClock } from '../domain/clock';
import { HealthService } from './health/health.service';
import { HttpExceptionFilter } from './http/http-exception.filter';
import { MessagingModule } from './messaging/messaging.module';
import { MongoModule } from './mongo/mongo.module';
import { getRootLogger } from './observability/logger';
import { MetricsRegistry } from './observability/metrics.registry';
import { MetricsServer } from './observability/metrics-server';
import { PrometheusBusinessTelemetry } from './observability/prometheus-business-telemetry';
import { TelemetryShutdownHook } from './observability/telemetry-shutdown.hook';

const REQUEST_ID_PATTERN = /^[\w.-]{1,128}$/;

/**
 * Infraestrutura comum aos dois processos (API e worker): configuração, logs,
 * métricas, MongoDB, RabbitMQ, relógio e health.
 */
@Global()
@Module({
  imports: [
    ConfigModule,
    LoggerModule.forRootAsync({
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) => ({
        pinoHttp: {
          logger: getRootLogger(config),
          genReqId: (request: IncomingMessage, response: ServerResponse) => {
            const incoming = request.headers['x-request-id'];
            const id =
              typeof incoming === 'string' && REQUEST_ID_PATTERN.test(incoming)
                ? incoming
                : randomUUID();
            response.setHeader('X-Request-Id', id);
            return id;
          },
          autoLogging: {
            ignore: (request: IncomingMessage) => /^\/health(\/|$)/.test(request.url ?? ''),
          },
          customLogLevel: (_request: IncomingMessage, response: ServerResponse, error?: Error) =>
            error || response.statusCode >= 500 ? 'error' : 'info',
          serializers: {
            req: (request: { id: unknown; method: unknown; url: unknown }) => ({
              id: request.id,
              method: request.method,
              url: request.url,
            }),
            res: (response: { statusCode: unknown }) => ({ statusCode: response.statusCode }),
          },
        },
      }),
    }),
    MongoModule,
    MessagingModule,
  ],
  providers: [
    { provide: Clock, useClass: SystemClock },
    { provide: RandomSource, useClass: MathRandomSource },
    MetricsRegistry,
    MetricsServer,
    { provide: BusinessTelemetry, useClass: PrometheusBusinessTelemetry },
    HealthService,
    HttpExceptionFilter,
    TelemetryShutdownHook,
  ],
  exports: [
    Clock,
    RandomSource,
    MetricsRegistry,
    MetricsServer,
    BusinessTelemetry,
    HealthService,
    HttpExceptionFilter,
  ],
})
export class CoreModule {}
