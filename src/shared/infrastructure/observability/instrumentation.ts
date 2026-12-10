/**
 * Bootstrap do OpenTelemetry. DEVE ser carregado antes de qualquer outro módulo:
 *   node --require ./dist/shared/infrastructure/observability/instrumentation.js dist/apps/api/main.js
 * As instrumentações fazem monkey-patch de http/express/mongodb no momento do require.
 */
import { hostname } from 'node:os';
import { OTLPLogExporter } from '@opentelemetry/exporter-logs-otlp-http';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { ExpressInstrumentation } from '@opentelemetry/instrumentation-express';
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import { MongoDBInstrumentation } from '@opentelemetry/instrumentation-mongodb';
import { NestInstrumentation } from '@opentelemetry/instrumentation-nestjs-core';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { BatchLogRecordProcessor } from '@opentelemetry/sdk-logs';
import { NodeSDK } from '@opentelemetry/sdk-node';
import { BatchSpanProcessor } from '@opentelemetry/sdk-trace-base';
import { ATTR_SERVICE_NAME, ATTR_SERVICE_VERSION } from '@opentelemetry/semantic-conventions';
import { registerTelemetry } from './telemetry-handle';

const IGNORED_PATHS = /^\/(health|metrics)(\/|$|\?)/;

function startTelemetry(): void {
  if (process.env.OTEL_SDK_DISABLED === 'true' || !process.env.OTEL_EXPORTER_OTLP_ENDPOINT) return;

  const sdk = new NodeSDK({
    resource: resourceFromAttributes({
      [ATTR_SERVICE_NAME]: process.env.OTEL_SERVICE_NAME ?? 'seat-reservation',
      [ATTR_SERVICE_VERSION]: process.env.APP_VERSION ?? '1.0.0',
      'service.instance.id': process.env.INSTANCE_ID ?? hostname(),
      'deployment.environment.name': process.env.DEPLOYMENT_ENVIRONMENT ?? 'local',
    }),
    spanProcessors: [new BatchSpanProcessor(new OTLPTraceExporter())],
    logRecordProcessors: [new BatchLogRecordProcessor(new OTLPLogExporter())],
    instrumentations: [
      new HttpInstrumentation({
        // Health checks e scrapes geram ruído e custo sem valor diagnóstico.
        ignoreIncomingRequestHook: (request) => IGNORED_PATHS.test(request.url ?? ''),
      }),
      new ExpressInstrumentation(),
      new NestInstrumentation(),
      // Só cria spans do Mongo dentro de uma operação rastreada (evita traces órfãos
      // dos loops de polling da outbox e da expiração).
      new MongoDBInstrumentation({ requireParentSpan: true }),
    ],
  });

  sdk.start();
  registerTelemetry({ shutdown: () => sdk.shutdown() });
}

startTelemetry();
