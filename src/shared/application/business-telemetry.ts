/**
 * Porta de métricas de negócio. A camada de aplicação registra fatos de negócio
 * sem depender de Prometheus (a implementação fica na infraestrutura).
 */
export type SettlementStatus = 'CONFIRMED' | 'CANCELLED';
export type IdempotencyOutcome =
  'replayed' | 'mismatch' | 'waited' | 'in_progress_timeout' | 'lease_taken_over';
export type PaymentOutcome = 'approved' | 'declined' | 'transient_error';

export abstract class BusinessTelemetry {
  abstract reservationCreated(): void;
  abstract reservationSettled(status: SettlementStatus, reason: string, ageSeconds: number): void;
  abstract idempotency(outcome: IdempotencyOutcome): void;
  abstract paymentAttempt(outcome: PaymentOutcome, durationSeconds: number): void;
}

export class NoopBusinessTelemetry extends BusinessTelemetry {
  reservationCreated(): void {}
  reservationSettled(): void {}
  idempotency(): void {}
  paymentAttempt(): void {}
}
