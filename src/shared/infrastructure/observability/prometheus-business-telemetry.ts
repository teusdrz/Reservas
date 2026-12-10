import { Injectable } from '@nestjs/common';
import {
  BusinessTelemetry,
  type IdempotencyOutcome,
  type PaymentOutcome,
  type SettlementStatus,
} from '../../application/business-telemetry';
import { MetricsRegistry } from './metrics.registry';

@Injectable()
export class PrometheusBusinessTelemetry extends BusinessTelemetry {
  constructor(private readonly metrics: MetricsRegistry) {
    super();
  }

  reservationCreated(): void {
    this.metrics.reservationsCreated.inc();
  }

  reservationSettled(status: SettlementStatus, reason: string, ageSeconds: number): void {
    this.metrics.reservationsSettled.inc({ status, reason });
    this.metrics.reservationSettlementDuration.observe({ status }, Math.max(0, ageSeconds));
  }

  idempotency(outcome: IdempotencyOutcome): void {
    this.metrics.idempotencyEvents.inc({ outcome });
  }

  paymentAttempt(outcome: PaymentOutcome, durationSeconds: number): void {
    this.metrics.paymentAttempts.inc({ outcome });
    this.metrics.paymentDuration.observe({ outcome }, durationSeconds);
  }
}
