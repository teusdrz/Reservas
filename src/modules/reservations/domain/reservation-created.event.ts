import type { ReservationSnapshot } from './reservation';

/** Contrato da mensagem publicada na fila (versionado para evolução compatível). */
export interface ReservationCreatedV1 {
  readonly type: 'ReservationCreated';
  readonly version: 1;
  readonly reservationId: string;
  readonly eventId: string;
  readonly seatIds: readonly string[];
  readonly createdAt: string;
  readonly expiresAt: string;
}

export function reservationCreatedV1(reservation: ReservationSnapshot): ReservationCreatedV1 {
  return {
    type: 'ReservationCreated',
    version: 1,
    reservationId: reservation.id,
    eventId: reservation.eventId,
    seatIds: reservation.seatIds,
    createdAt: reservation.createdAt.toISOString(),
    expiresAt: reservation.expiresAt.toISOString(),
  };
}

export function isReservationCreatedV1(value: unknown): value is ReservationCreatedV1 {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    candidate.type === 'ReservationCreated' &&
    candidate.version === 1 &&
    typeof candidate.reservationId === 'string' &&
    /^[a-f0-9]{24}$/i.test(candidate.reservationId) &&
    typeof candidate.eventId === 'string' &&
    Array.isArray(candidate.seatIds)
  );
}
