import type { Reservation, ReservationStatus } from '../domain/reservation';

export interface ReservationResponse {
  readonly id: string;
  readonly eventId: string;
  readonly seatIds: readonly string[];
  readonly status: ReservationStatus;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export function presentReservation(reservation: Reservation): ReservationResponse {
  const snapshot = reservation.toSnapshot();
  return {
    id: snapshot.id,
    eventId: snapshot.eventId,
    seatIds: snapshot.seatIds,
    status: snapshot.status,
    createdAt: snapshot.createdAt.toISOString(),
    updatedAt: snapshot.updatedAt.toISOString(),
  };
}
