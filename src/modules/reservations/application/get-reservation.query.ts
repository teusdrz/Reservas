import { Injectable } from '@nestjs/common';
import { ReservationNotFoundError } from '../../../shared/domain/errors';
import type { Reservation } from '../domain/reservation';
import { ReservationRepository } from './ports';

@Injectable()
export class GetReservationQuery {
  constructor(private readonly reservations: ReservationRepository) {}

  async execute(reservationId: string): Promise<Reservation> {
    const reservation = await this.reservations.findById(reservationId);
    if (!reservation) throw new ReservationNotFoundError(reservationId);
    return reservation;
  }
}
