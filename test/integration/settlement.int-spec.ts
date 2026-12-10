import { ObjectId } from 'mongodb';
import { ExpireReservationsUseCase } from '../../src/modules/expiration/application/expire-reservations.use-case';
import { ProcessPaymentUseCase } from '../../src/modules/payments/application/process-payment.use-case';
import {
  type PaymentDecision,
  PaymentGateway,
} from '../../src/modules/payments/domain/payment-gateway';
import {
  CancellationReason,
  ReservationStatus,
} from '../../src/modules/reservations/domain/reservation';
import { NoopBusinessTelemetry } from '../../src/shared/application/business-telemetry';
import { MutableClock } from '../support/clock';
import { type MongoTestContext, createMongoTestContext } from './support/mongo-test-context';

class FixedGateway extends PaymentGateway {
  constructor(private readonly decision: PaymentDecision) {
    super();
  }
  charge(): Promise<PaymentDecision> {
    return Promise.resolve(this.decision);
  }
}

describe('Liquidação de reservas (MongoDB real)', () => {
  let ctx: MongoTestContext;

  beforeAll(async () => {
    ctx = await createMongoTestContext({ HOLD_TTL_SECONDS: '60' });
  });

  afterAll(async () => {
    await ctx.dispose();
  });

  async function pendingReservation(seatIds: string[]) {
    const { event } = await ctx.createEvent.execute({
      name: 'Liquidação',
      startsAt: '2027-03-10T20:00:00Z',
      rows: 1,
      seatsPerRow: 6,
    });
    const reservation = await ctx.createReservation.execute({
      eventId: event.id,
      seatIds,
      idempotencyKey: new ObjectId().toHexString(),
    });
    return { eventId: event.id, reservation };
  }

  const seatsOf = (eventId: string) =>
    ctx.collections.seats.find({ eventId: new ObjectId(eventId) }).toArray();

  it('aprovado → CONFIRMED e assentos SOLD', async () => {
    const { eventId, reservation } = await pendingReservation(['A1', 'A2']);
    const process = new ProcessPaymentUseCase(
      ctx.reservations,
      new FixedGateway('APPROVED'),
      new NoopBusinessTelemetry(),
      ctx.clock,
    );
    await expect(process.execute(reservation.id)).resolves.toBe('CONFIRMED');
    const seats = await seatsOf(eventId);
    expect(seats.filter((seat) => seat.status === 'SOLD').map((seat) => seat.seatId)).toEqual([
      'A1',
      'A2',
    ]);
    await expect(ctx.seats.inventoryOf(eventId)).resolves.toEqual({
      total: 6,
      available: 4,
      held: 0,
      sold: 2,
    });
  });

  it('recusado → CANCELLED e assentos voltam a AVAILABLE (sem reservationId)', async () => {
    const { eventId, reservation } = await pendingReservation(['A3']);
    const process = new ProcessPaymentUseCase(
      ctx.reservations,
      new FixedGateway('DECLINED'),
      new NoopBusinessTelemetry(),
      ctx.clock,
    );
    await expect(process.execute(reservation.id)).resolves.toBe('CANCELLED');
    const seat = (await seatsOf(eventId)).find((candidate) => candidate.seatId === 'A3');
    expect(seat).toMatchObject({ status: 'AVAILABLE', reservationId: null });
  });

  it('CONCORRÊNCIA: confirmação × expiração × duplicatas → exatamente uma liquidação', async () => {
    const { eventId, reservation } = await pendingReservation(['A4', 'A5']);
    const now = new Date();
    const confirm = reservation.settle(ReservationStatus.CONFIRMED, now);
    const expire = reservation.settle(
      ReservationStatus.CANCELLED,
      now,
      CancellationReason.HOLD_EXPIRED,
    );

    const results = await Promise.all([
      ...Array.from({ length: 5 }, () => ctx.reservations.settle(confirm)),
      ...Array.from({ length: 5 }, () => ctx.reservations.settle(expire)),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);

    const stored = await ctx.reservations.findById(reservation.id);
    const seats = (await seatsOf(eventId)).filter((seat) => ['A4', 'A5'].includes(seat.seatId));
    const expectedSeatStatus = stored?.status === 'CONFIRMED' ? 'SOLD' : 'AVAILABLE';
    expect(seats.every((seat) => seat.status === expectedSeatStatus)).toBe(true);
  });

  it('expiração cancela holds vencidos e devolve os assentos', async () => {
    const { eventId, reservation } = await pendingReservation(['A6']);
    const clock = new MutableClock(new Date());
    clock.advance(61_000);
    const expire = new ExpireReservationsUseCase(
      ctx.reservations,
      new NoopBusinessTelemetry(),
      clock,
    );

    await expect(expire.execute(100)).resolves.toBeGreaterThanOrEqual(1);
    await expect(ctx.reservations.findById(reservation.id)).resolves.toMatchObject({
      status: 'CANCELLED',
    });
    const seat = (await seatsOf(eventId)).find((candidate) => candidate.seatId === 'A6');
    expect(seat).toMatchObject({ status: 'AVAILABLE', reservationId: null });
    await expect(ctx.reservations.oldestPendingCreatedAt()).resolves.toBeNull();
  });
});
