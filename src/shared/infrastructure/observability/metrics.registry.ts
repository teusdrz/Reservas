import { Inject, Injectable } from '@nestjs/common';
import { Counter, Gauge, Histogram, Registry, collectDefaultMetrics } from 'prom-client';
import { APP_CONFIG, type AppConfig } from '../../../config/app-config';

const LATENCY_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];
const SETTLEMENT_BUCKETS = [0.25, 0.5, 1, 1.5, 2, 3, 5, 10, 20, 30, 60, 120, 300];

/**
 * Métricas Prometheus da aplicação. Cardinalidade controlada: labels usam apenas
 * valores de conjunto fechado (rota-template, status, código de erro) — nunca ids.
 */
@Injectable()
export class MetricsRegistry {
  readonly registry = new Registry();

  // --- HTTP (RED: rate, errors, duration) -------------------------------------
  readonly httpRequestDuration = new Histogram({
    name: 'http_server_request_duration_seconds',
    help: 'Duração das requisições HTTP por rota-template, método e status',
    labelNames: ['method', 'route', 'status_code'] as const,
    buckets: LATENCY_BUCKETS,
    registers: [this.registry],
  });
  readonly httpErrors = new Counter({
    name: 'http_server_errors_total',
    help: 'Respostas de erro por rota, status e código de erro de negócio',
    labelNames: ['route', 'status_code', 'code'] as const,
    registers: [this.registry],
  });

  // --- Negócio ---------------------------------------------------------------
  readonly reservationsCreated = new Counter({
    name: 'reservations_created_total',
    help: 'Reservas criadas (replays idempotentes não contam)',
    registers: [this.registry],
  });
  readonly reservationsSettled = new Counter({
    name: 'reservations_settled_total',
    help: 'Reservas liquidadas por status final e motivo',
    labelNames: ['status', 'reason'] as const,
    registers: [this.registry],
  });
  readonly reservationSettlementDuration = new Histogram({
    name: 'reservation_settlement_duration_seconds',
    help: 'Tempo entre a criação da reserva e o estado final (CONFIRMED/CANCELLED)',
    labelNames: ['status'] as const,
    buckets: SETTLEMENT_BUCKETS,
    registers: [this.registry],
  });
  readonly idempotencyEvents = new Counter({
    name: 'idempotency_events_total',
    help: 'Eventos de idempotência: replay, mismatch (422), espera, timeout (409), takeover',
    labelNames: ['outcome'] as const,
    registers: [this.registry],
  });
  readonly reservationsPending = new Gauge({
    name: 'reservations_pending',
    help: 'Reservas atualmente em PENDING',
    registers: [this.registry],
  });
  readonly pendingOldestAge = new Gauge({
    name: 'reservations_pending_oldest_age_seconds',
    help: 'Idade da reserva PENDING mais antiga (detecta reservas presas)',
    registers: [this.registry],
  });

  // --- Pagamento / worker ----------------------------------------------------
  readonly paymentAttempts = new Counter({
    name: 'payment_attempts_total',
    help: 'Tentativas no gateway de pagamento por resultado',
    labelNames: ['outcome'] as const,
    registers: [this.registry],
  });
  readonly paymentDuration = new Histogram({
    name: 'payment_gateway_duration_seconds',
    help: 'Latência do gateway de pagamento simulado',
    labelNames: ['outcome'] as const,
    buckets: [0.1, 0.25, 0.5, 0.75, 1, 1.5, 2, 3, 5],
    registers: [this.registry],
  });
  readonly messagesProcessed = new Counter({
    name: 'worker_messages_total',
    help: 'Mensagens processadas pelo worker por resultado',
    labelNames: ['result'] as const,
    registers: [this.registry],
  });
  readonly messagesRetried = new Counter({
    name: 'worker_message_retries_total',
    help: 'Mensagens reencaminhadas para fila de retry (por tentativa)',
    labelNames: ['attempt'] as const,
    registers: [this.registry],
  });
  readonly messagesDeadLettered = new Counter({
    name: 'worker_messages_dead_lettered_total',
    help: 'Mensagens enviadas à DLQ por motivo',
    labelNames: ['reason'] as const,
    registers: [this.registry],
  });
  readonly inflightMessages = new Gauge({
    name: 'worker_inflight_messages',
    help: 'Mensagens em processamento neste worker',
    registers: [this.registry],
  });

  // --- Outbox / infraestrutura -----------------------------------------------
  readonly outboxPublished = new Counter({
    name: 'outbox_published_total',
    help: 'Mensagens da outbox publicadas no broker',
    labelNames: ['path'] as const,
    registers: [this.registry],
  });
  readonly outboxPublishFailures = new Counter({
    name: 'outbox_publish_failures_total',
    help: 'Falhas ao publicar mensagens da outbox (serão repetidas)',
    registers: [this.registry],
  });
  readonly outboxLag = new Histogram({
    name: 'outbox_publish_lag_seconds',
    help: 'Atraso entre gravar na outbox e publicar no broker',
    buckets: [0.005, 0.01, 0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 30, 60],
    registers: [this.registry],
  });
  readonly outboxPending = new Gauge({
    name: 'outbox_pending_messages',
    help: 'Mensagens pendentes na outbox',
    registers: [this.registry],
  });
  readonly transactionRetries = new Counter({
    name: 'mongo_transaction_retries_total',
    help: 'Transações repetidas por conflito transitório (WriteConflict)',
    labelNames: ['operation'] as const,
    registers: [this.registry],
  });

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.registry.setDefaultLabels({ service: config.serviceName });
    collectDefaultMetrics({ register: this.registry });
  }

  contentType(): string {
    return this.registry.contentType;
  }

  render(): Promise<string> {
    return this.registry.metrics();
  }
}
