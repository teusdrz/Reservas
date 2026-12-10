import {
  type Context,
  ROOT_CONTEXT,
  type Span,
  SpanKind,
  SpanStatusCode,
  context,
  propagation,
  trace,
} from '@opentelemetry/api';

export const tracer = trace.getTracer('seat-reservation');

/** Serializa o contexto ativo (W3C traceparent/tracestate) para atravessar a fila. */
export function captureTraceCarrier(from: Context = context.active()): Record<string, string> {
  const carrier: Record<string, string> = {};
  propagation.inject(from, carrier);
  return carrier;
}

export function contextFromCarrier(carrier: Record<string, unknown> | undefined): Context {
  if (!carrier) return ROOT_CONTEXT;
  const normalized: Record<string, string> = {};
  for (const [key, value] of Object.entries(carrier)) {
    if (typeof value === 'string') normalized[key] = value;
    else if (Buffer.isBuffer(value)) normalized[key] = value.toString('utf8');
  }
  return propagation.extract(ROOT_CONTEXT, normalized);
}

/** Executa `work` dentro de um span filho de `parent`, registrando exceções. */
export async function inSpan<T>(
  name: string,
  options: {
    kind: SpanKind;
    attributes?: Record<string, string | number | boolean>;
    parent?: Context;
  },
  work: (span: Span) => Promise<T>,
): Promise<T> {
  return tracer.startActiveSpan(
    name,
    { kind: options.kind, ...(options.attributes && { attributes: options.attributes }) },
    options.parent ?? context.active(),
    async (span) => {
      try {
        return await work(span);
      } catch (error) {
        span.recordException(error instanceof Error ? error : new Error(String(error)));
        span.setStatus({ code: SpanStatusCode.ERROR });
        throw error;
      } finally {
        span.end();
      }
    },
  );
}

export { SpanKind };
