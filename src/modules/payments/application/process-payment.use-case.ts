import { performance } from 'node:perf_hooks';
import { Injectable, Logger } from '@nestjs/common';
import { BusinessTelemetry } from '../../../shared/application/business-telemetry';
import { Clock } from '../../../shared/domain/clock';
import { ReservationRepository } from '../../reservations/application/ports';
import {
  CancellationReason,
  type Reservation,
  ReservationStatus,
  type Settlement,
} from '../../reservations/domain/reservation';
import { PaymentGateway, TransientPaymentError } from '../domain/payment-gateway';

export type PaymentProcessingResult =
  'CONFIRMED' | 'CANCELLED' | 'EXPIRED' | 'ALREADY_SETTLED' | 'NOT_FOUND' | 'LOST_RACE';

/**
 * Consumidor idempotente: a fila entrega "pelo menos uma vez", então reprocessar a
 * mesma mensagem nunca pode cobrar/liquidar duas vezes. A guarda é o estado PENDING,
 * verificado atomicamente na liquidação.
 */
@Injectable()
export class ProcessPaymentUseCase {
  private readonly logger = new Logger(ProcessPaymentUseCase.name);

  constructor(
    private readonly reservations: ReservationRepository,
    private readonly gateway: PaymentGateway,
    private readonly telemetry: BusinessTelemetry,
    private readonly clock: Clock,
  ) {}

  async execute(reservationId: string): Promise<PaymentProcessingResult> {
    const reservation = await this.reservations.findById(reservationId);
    if (!reservation) {
      this.logger.warn({ msg: 'reservation not found for payment', reservationId });
      return 'NOT_FOUND';
    }
    if (!reservation.isPending()) return 'ALREADY_SETTLED';

    if (reservation.isExpired(this.clock.now())) {
      const expired = await this.apply(
        reservation,
        reservation.settle(
          ReservationStatus.CANCELLED,
          this.clock.now(),
          CancellationReason.HOLD_EXPIRED,
        ),
      );
      return expired ? 'EXPIRED' : 'LOST_RACE';
    }

    const startedAt = performance.now();
    let decision;
    try {
      decision = await this.gateway.charge({
        reservationId: reservation.id,
        seatCount: reservation.seatIds.length,
      });
    } catch (error) {
      if (error instanceof TransientPaymentError) {
        this.telemetry.paymentAttempt('transient_error', elapsedSeconds(startedAt));
      }
      throw error;
    }
    this.telemetry.paymentAttempt(
      decision === 'APPROVED' ? 'approved' : 'declined',
      elapsedSeconds(startedAt),
    );

    const now = this.clock.now();
    const settlement =
      decision === 'APPROVED'
        ? reservation.settle(ReservationStatus.CONFIRMED, now)
        : reservation.settle(ReservationStatus.CANCELLED, now, CancellationReason.PAYMENT_DECLINED);

    if (await this.apply(reservation, settlement))
      return settlement.to.status as 'CONFIRMED' | 'CANCELLED';

    if (decision === 'APPROVED') {
      // Pagamento aprovado, mas a reserva já foi liquidada (ex.: expirou em paralelo).
      // Em produção: emitir comando de estorno (compensação). Aqui registramos o fato.
      this.logger.warn({
        msg: 'payment approved for already settled reservation: refund required',
        reservationId,
      });
    }
    return 'LOST_RACE';
  }

  private async apply(reservation: Reservation, settlement: Settlement): Promise<boolean> {
    const applied = await this.reservations.settle(settlement);
    if (applied) {
      const ageSeconds =
        (settlement.to.updatedAt.getTime() - reservation.createdAt.getTime()) / 1_000;
      this.telemetry.reservationSettled(
        settlement.to.status as 'CONFIRMED' | 'CANCELLED',
        settlement.to.cancellationReason ?? 'PAYMENT_APPROVED',
        ageSeconds,
      );
    }
    return applied;
  }
}

function elapsedSeconds(startedAt: number): number {
  return (performance.now() - startedAt) / 1_000;
}
