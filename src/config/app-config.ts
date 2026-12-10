import { hostname } from 'node:os';
import { ConfigError, type Env, readFloat, readInt, readIntList, readString } from './env';

export const APP_CONFIG = Symbol('APP_CONFIG');

export interface PaymentConfig {
  readonly minLatencyMs: number;
  readonly maxLatencyMs: number;
  readonly declineRate: number;
  readonly transientErrorRate: number;
  /** Atrasos entre tentativas (um por fila de retry). Total de tentativas = delays + 1. */
  readonly retryDelaysMs: readonly number[];
  readonly maxAttempts: number;
}

export interface AppConfig {
  readonly serviceName: string;
  readonly instanceId: string;
  readonly logLevel: string;
  readonly http: { readonly port: number; readonly bodyLimit: string };
  readonly metrics: { readonly port: number };
  readonly mongo: {
    readonly url: string;
    readonly dbName: string;
    readonly maxPoolSize: number;
    readonly serverSelectionTimeoutMs: number;
  };
  readonly rabbitmq: { readonly url: string; readonly prefetch: number };
  readonly reservation: { readonly holdTtlSeconds: number };
  readonly idempotency: {
    readonly waitTimeoutMs: number;
    readonly leaseMs: number;
    readonly retentionSeconds: number;
  };
  readonly outbox: {
    readonly pollIntervalMs: number;
    readonly batchSize: number;
    readonly leaseMs: number;
  };
  readonly payment: PaymentConfig;
  readonly expiration: { readonly sweepIntervalMs: number; readonly batchSize: number };
  readonly shutdown: { readonly graceMs: number };
  /** Avisos não fatais (ex.: TTL de hold menor que o pior caso de processamento do pagamento). */
  readonly warnings: readonly string[];
}

export function loadConfig(env: Env = process.env): AppConfig {
  const payment = loadPaymentConfig(env);
  const holdTtlSeconds = readInt(env, 'HOLD_TTL_SECONDS', 120, { min: 1, max: 86_400 });

  const config: AppConfig = {
    serviceName: readString(env, 'OTEL_SERVICE_NAME', 'seat-reservation'),
    instanceId: readString(env, 'INSTANCE_ID', hostname()),
    logLevel: readString(env, 'LOG_LEVEL', 'info'),
    http: {
      port: readInt(env, 'PORT', 3000, { min: 1, max: 65_535 }),
      bodyLimit: readString(env, 'HTTP_BODY_LIMIT', '16kb'),
    },
    metrics: { port: readInt(env, 'METRICS_PORT', 9464, { min: 1, max: 65_535 }) },
    mongo: {
      url: readString(env, 'MONGO_URL', 'mongodb://localhost:27017/?replicaSet=rs0'),
      dbName: readString(env, 'MONGO_DB', 'seat_reservation'),
      maxPoolSize: readInt(env, 'MONGO_MAX_POOL_SIZE', 50, { min: 1, max: 1_000 }),
      serverSelectionTimeoutMs: readInt(env, 'MONGO_SERVER_SELECTION_TIMEOUT_MS', 5_000, {
        min: 100,
      }),
    },
    rabbitmq: {
      url: readString(env, 'RABBITMQ_URL', 'amqp://reservation:reservation@localhost:5672'),
      prefetch: readInt(env, 'WORKER_PREFETCH', 16, { min: 1, max: 1_000 }),
    },
    reservation: { holdTtlSeconds },
    idempotency: {
      waitTimeoutMs: readInt(env, 'IDEMPOTENCY_WAIT_TIMEOUT_MS', 3_000, { min: 0, max: 30_000 }),
      leaseMs: readInt(env, 'IDEMPOTENCY_LEASE_MS', 15_000, { min: 1_000 }),
      retentionSeconds: readInt(env, 'IDEMPOTENCY_RETENTION_SECONDS', 86_400, { min: 60 }),
    },
    outbox: {
      pollIntervalMs: readInt(env, 'OUTBOX_POLL_INTERVAL_MS', 500, { min: 50 }),
      batchSize: readInt(env, 'OUTBOX_BATCH_SIZE', 50, { min: 1, max: 1_000 }),
      leaseMs: readInt(env, 'OUTBOX_LEASE_MS', 10_000, { min: 1_000 }),
    },
    payment,
    expiration: {
      sweepIntervalMs: readInt(env, 'EXPIRATION_SWEEP_INTERVAL_MS', 2_000, { min: 100 }),
      batchSize: readInt(env, 'EXPIRATION_BATCH_SIZE', 100, { min: 1, max: 5_000 }),
    },
    shutdown: { graceMs: readInt(env, 'SHUTDOWN_GRACE_MS', 15_000, { min: 0, max: 120_000 }) },
    warnings: collectWarnings(payment, holdTtlSeconds),
  };
  return Object.freeze(config);
}

function loadPaymentConfig(env: Env): PaymentConfig {
  const minLatencyMs = readInt(env, 'PAYMENT_MIN_LATENCY_MS', 200, { min: 0 });
  const maxLatencyMs = readInt(env, 'PAYMENT_MAX_LATENCY_MS', 1_500, { min: 0 });
  if (minLatencyMs > maxLatencyMs) {
    throw new ConfigError(
      `PAYMENT_MIN_LATENCY_MS (${minLatencyMs}) não pode ser maior que PAYMENT_MAX_LATENCY_MS (${maxLatencyMs})`,
    );
  }
  const retryDelaysMs = readIntList(env, 'PAYMENT_RETRY_DELAYS_MS', [1_000, 4_000, 16_000], {
    min: 1,
    max: 3_600_000,
  });
  return {
    minLatencyMs,
    maxLatencyMs,
    declineRate: readFloat(env, 'PAYMENT_DECLINE_RATE', 0.2, { min: 0, max: 1 }),
    transientErrorRate: readFloat(env, 'PAYMENT_TRANSIENT_ERROR_RATE', 0, { min: 0, max: 1 }),
    retryDelaysMs,
    maxAttempts: retryDelaysMs.length + 1,
  };
}

function collectWarnings(payment: PaymentConfig, holdTtlSeconds: number): string[] {
  const worstCaseMs =
    payment.maxLatencyMs * payment.maxAttempts +
    payment.retryDelaysMs.reduce((total, delay) => total + delay, 0);
  if (holdTtlSeconds * 1_000 > worstCaseMs) return [];
  return [
    `HOLD_TTL_SECONDS (${holdTtlSeconds}s) é menor que o pior caso de pagamento com retries ` +
      `(~${Math.ceil(worstCaseMs / 1_000)}s): reservas podem expirar antes do gateway responder.`,
  ];
}
