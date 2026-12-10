import { ROOT_CONTEXT, TraceFlags, trace } from '@opentelemetry/api';
import { type Logger as OtelLogger, SeverityNumber, logs } from '@opentelemetry/api-logs';

const SEVERITY: Readonly<Record<string, SeverityNumber>> = {
  trace: SeverityNumber.TRACE,
  debug: SeverityNumber.DEBUG,
  info: SeverityNumber.INFO,
  warn: SeverityNumber.WARN,
  error: SeverityNumber.ERROR,
  fatal: SeverityNumber.FATAL,
};

const HEX_TRACE_ID = /^[a-f0-9]{32}$/;
const HEX_SPAN_ID = /^[a-f0-9]{16}$/;

/**
 * Destino pino que reenvia cada linha JSON, intacta, como LogRecord OTLP.
 *
 * - O corpo do log no Loki é exatamente o JSON emitido no stdout (consultável com `| json`).
 * - trace_id/span_id também vão no contexto do LogRecord → Loki grava como structured
 *   metadata, permitindo o salto log → trace no Grafana.
 * - Evita montar o socket do Docker (promtail/alloy) só para coletar logs.
 */
export class OtlpLogStream {
  private readonly logger: OtelLogger = logs.getLogger('pino');

  write(line: string): void {
    let record: Record<string, unknown>;
    try {
      record = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return;
    }
    const level = typeof record.level === 'string' ? record.level : 'info';
    const traceId = typeof record.trace_id === 'string' ? record.trace_id : undefined;
    const spanId = typeof record.span_id === 'string' ? record.span_id : undefined;
    const context =
      traceId && spanId && HEX_TRACE_ID.test(traceId) && HEX_SPAN_ID.test(spanId)
        ? trace.setSpanContext(ROOT_CONTEXT, {
            traceId,
            spanId,
            traceFlags: TraceFlags.SAMPLED,
            isRemote: false,
          })
        : undefined;
    const time = typeof record.time === 'string' ? Date.parse(record.time) : Date.now();

    this.logger.emit({
      body: line.trimEnd(),
      severityNumber: SEVERITY[level] ?? SeverityNumber.INFO,
      severityText: level.toUpperCase(),
      timestamp: Number.isNaN(time) ? Date.now() : time,
      ...(context && { context }),
    });
  }
}
