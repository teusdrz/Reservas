import { context, isSpanContextValid, trace } from '@opentelemetry/api';
import { Logger as NestPinoLogger, PinoLogger } from 'nestjs-pino';
import pino, { type Logger } from 'pino';
import { type AppConfig } from '../../../config/app-config';
import { isTelemetryEnabled } from './telemetry-handle';
import { OtlpLogStream } from './otlp-log-stream';

/**
 * Logger raiz: JSON estruturado no stdout com trace_id/span_id em toda linha
 * (correlação log ↔ trace), e cópia via OTLP para o Loki quando a telemetria está ativa.
 */
export function createRootLogger(
  config: Pick<AppConfig, 'serviceName' | 'instanceId' | 'logLevel'>,
): Logger {
  const streams: pino.StreamEntry[] = [{ stream: pino.destination({ dest: 1, sync: true }) }];
  if (isTelemetryEnabled()) streams.push({ stream: new OtlpLogStream() });

  return pino(
    {
      level: config.logLevel,
      base: { service: config.serviceName, instance: config.instanceId },
      timestamp: pino.stdTimeFunctions.isoTime,
      messageKey: 'msg',
      formatters: { level: (label) => ({ level: label }) },
      mixin() {
        const spanContext = trace.getSpan(context.active())?.spanContext();
        return spanContext && isSpanContextValid(spanContext)
          ? { trace_id: spanContext.traceId, span_id: spanContext.spanId }
          : {};
      },
      redact: {
        paths: ['req.headers.authorization', 'req.headers.cookie', 'res.headers["set-cookie"]'],
        censor: '[REDACTED]',
      },
      serializers: { err: pino.stdSerializers.err },
    },
    pino.multistream(streams),
  );
}

let rootLogger: Logger | undefined;

/** Um único logger raiz por processo (mesmos destinos para Nest, pino-http e bootstrap). */
export function getRootLogger(
  config: Pick<AppConfig, 'serviceName' | 'instanceId' | 'logLevel'>,
): Logger {
  rootLogger ??= createRootLogger(config);
  return rootLogger;
}

/**
 * Logger do Nest disponível ANTES da injeção de dependências terminar: logs da subida
 * (ex.: "mongodb not reachable yet, retrying") saem em JSON imediatamente, em vez de
 * ficarem presos no buffer enquanto o processo tenta conectar.
 */
export function createBootstrapLogger(
  config: Pick<AppConfig, 'serviceName' | 'instanceId' | 'logLevel'>,
): NestPinoLogger {
  const params = { pinoHttp: { logger: getRootLogger(config) } };
  return new NestPinoLogger(new PinoLogger(params), params);
}
