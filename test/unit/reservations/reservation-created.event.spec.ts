import {
  isReservationCreatedV1,
  reservationCreatedV1,
} from '../../../src/modules/reservations/domain/reservation-created.event';
import { Reservation } from '../../../src/modules/reservations/domain/reservation';

describe('ReservationCreated v1', () => {
  const reservation = Reservation.place({
    id: 'a'.repeat(24),
    eventId: 'b'.repeat(24),
    seatIds: ['A1'],
    idempotencyKey: 'k',
    now: new Date('2026-12-04T15:00:00.000Z'),
    holdTtlSeconds: 60,
  });

  it('serializa o contrato e valida a ida e volta', () => {
    const message = reservationCreatedV1(reservation.toSnapshot());
    expect(message).toMatchObject({
      type: 'ReservationCreated',
      version: 1,
      reservationId: 'a'.repeat(24),
    });
    expect(isReservationCreatedV1(JSON.parse(JSON.stringify(message)))).toBe(true);
  });

  it.each([
    null,
    'x',
    {},
    { type: 'ReservationCreated', version: 2 },
    { type: 'ReservationCreated', version: 1, reservationId: 'nope', eventId: 'e', seatIds: [] },
  ])('rejeita mensagens fora do contrato: %j', (payload) => {
    expect(isReservationCreatedV1(payload)).toBe(false);
  });
});
