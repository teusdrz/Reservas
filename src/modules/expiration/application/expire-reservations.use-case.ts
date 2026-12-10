import { Injectable } from '@nestjs/common';
import { BusinessTelemetry } from '../../../shared/application/business-telemetry';
import { Clock } from '../../../shared/domain/clock';
import { ReservationRepository } from '../../reservations/application/ports';
import { CancellationReason, ReservationStatus } from '../../reservations/domain/reservation';

/**
 * Rede de segurança para "nenhuma reserva PENDING para sempre": cancela holds vencidos
 * e devolve os assentos. Seguro com N réplicas: a liquidação é condicional (status =
 * PENDING) e transacional, então duas réplicas nunca cancelam a mesma reserva duas vezes.
 */
@Injectable()
export class ExpireReservationsUseCase {
  constructor(
    private readonly reservations: ReservationRepository,
    private readonly telemetry: BusinessTelemetry,
    private readonly clock: Clock,
  ) {}

  async execute(batchSize: number): Promise<number> {
    const now = this.clock.now();
    const expired = await this.reservations.findExpiredPending(now, batchSize);
    let cancelled = 0;
    for (const reservation of expired) {
      const settlement = reservation.settle(
        ReservationStatus.CANCELLED,
        now,
        CancellationReason.HOLD_EXPIRED,
      );
      if (await this.reservations.settle(settlement)) {
        cancelled++;
        this.telemetry.reservationSettled(
          'CANCELLED',
          CancellationReason.HOLD_EXPIRED,
          (now.getTime() - reservation.createdAt.getTime()) / 1_000,
        );
      }
    }
    return cancelled;
  }
}
