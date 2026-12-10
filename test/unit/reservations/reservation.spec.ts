import {
  CancellationReason,
  Reservation,
  ReservationStatus,
  seatStatusFor,
} from '../../../src/modules/reservations/domain/reservation';
import { InvariantViolationError } from '../../../src/shared/domain/errors';

const NOW = new Date('2026-12-04T15:00:00.000Z');

function placeReservation(): Reservation {
  return Reservation.place({
    id: 'a'.repeat(24),
    eventId: 'b'.repeat(24),
    seatIds: ['B7', 'B8'],
    idempotencyKey: 'key-1',
    now: NOW,
    holdTtlSeconds: 60,
  });
}

describe('Reservation', () => {
  it('nasce PENDING com expiração calculada pelo TTL do hold', () => {
    const snapshot = placeReservation().toSnapshot();
    expect(snapshot.status).toBe(ReservationStatus.PENDING);
    expect(snapshot.createdAt).toEqual(NOW);
    expect(snapshot.expiresAt).toEqual(new Date(NOW.getTime() + 60_000));
    expect(snapshot.cancellationReason).toBeNull();
  });

  it('expira somente após o TTL', () => {
    const reservation = placeReservation();
    expect(reservation.isExpired(new Date(NOW.getTime() + 59_999))).toBe(false);
    expect(reservation.isExpired(new Date(NOW.getTime() + 60_000))).toBe(true);
  });

  it('confirma: reserva CONFIRMED e assentos SOLD', () => {
    const later = new Date(NOW.getTime() + 1_000);
    const settlement = placeReservation().settle(ReservationStatus.CONFIRMED, later);
    expect(settlement.to.status).toBe(ReservationStatus.CONFIRMED);
    expect(settlement.to.updatedAt).toEqual(later);
    expect(settlement.seatStatus).toBe('SOLD');
  });

  it('cancela: reserva CANCELLED com motivo e assentos liberados', () => {
    const settlement = placeReservation().settle(
      ReservationStatus.CANCELLED,
      NOW,
      CancellationReason.PAYMENT_DECLINED,
    );
    expect(settlement.to.cancellationReason).toBe(CancellationReason.PAYMENT_DECLINED);
    expect(settlement.seatStatus).toBe('AVAILABLE');
  });

  it('não permite cancelar sem motivo', () => {
    expect(() => placeReservation().settle(ReservationStatus.CANCELLED, NOW)).toThrow(
      InvariantViolationError,
    );
  });

  it.each([ReservationStatus.CONFIRMED, ReservationStatus.CANCELLED])(
    'estados finais são terminais (%s)',
    (status) => {
      const settled = Reservation.restore({ ...placeReservation().toSnapshot(), status });
      expect(() => settled.settle(ReservationStatus.CONFIRMED, NOW)).toThrow(
        InvariantViolationError,
      );
      expect(settled.isExpired(new Date(NOW.getTime() + 999_999))).toBe(false);
    },
  );

  it('mapeia estado da reserva para estado do assento', () => {
    expect(seatStatusFor(ReservationStatus.PENDING)).toBe('HELD');
    expect(seatStatusFor(ReservationStatus.CONFIRMED)).toBe('SOLD');
    expect(seatStatusFor(ReservationStatus.CANCELLED)).toBe('AVAILABLE');
  });
});
