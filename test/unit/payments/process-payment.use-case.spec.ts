import { ExpireReservationsUseCase } from '../../../src/modules/expiration/application/expire-reservations.use-case';
import { ProcessPaymentUseCase } from '../../../src/modules/payments/application/process-payment.use-case';
import {
  type PaymentDecision,
  PaymentGateway,
  TransientPaymentError,
} from '../../../src/modules/payments/domain/payment-gateway';
import { Reservation } from '../../../src/modules/reservations/domain/reservation';
import { NoopBusinessTelemetry } from '../../../src/shared/application/business-telemetry';
import { MutableClock } from '../../support/clock';
import { InMemoryDatabase, InMemoryReservationRepository, newId } from '../../support/in-memory';

class StubGateway extends PaymentGateway {
  calls = 0;
  constructor(private readonly behaviour: () => Promise<PaymentDecision>) {
    super();
  }
  charge(): Promise<PaymentDecision> {
    this.calls++;
    return this.behaviour();
  }
}

function setup(behaviour: () => Promise<PaymentDecision> = () => Promise.resolve('APPROVED')) {
  const db = new InMemoryDatabase();
  const clock = new MutableClock();
  const repository = new InMemoryReservationRepository(db);
  const gateway = new StubGateway(behaviour);
  const telemetry = new NoopBusinessTelemetry();
  const process = new ProcessPaymentUseCase(repository, gateway, telemetry, clock);
  const expire = new ExpireReservationsUseCase(repository, telemetry, clock);

  const eventId = newId();
  db.seats.set(eventId, [
    { seatId: 'A1', row: 0, number: 1, status: 'AVAILABLE', reservationId: null },
    { seatId: 'A2', row: 0, number: 2, status: 'AVAILABLE', reservationId: null },
  ]);
  const reservation = Reservation.place({
    id: newId(),
    eventId,
    seatIds: ['A1', 'A2'],
    idempotencyKey: 'k',
    now: clock.now(),
    holdTtlSeconds: 60,
  });
  db.reservations.set(reservation.id, reservation.toSnapshot());
  for (const seat of db.seatsOf(eventId)) {
    seat.status = 'HELD';
    seat.reservationId = reservation.id;
  }
  return { db, clock, process, expire, gateway, reservationId: reservation.id, eventId };
}

describe('ProcessPaymentUseCase', () => {
  it('aprovado → CONFIRMED e assentos SOLD', async () => {
    const ctx = setup(() => Promise.resolve('APPROVED'));
    await expect(ctx.process.execute(ctx.reservationId)).resolves.toBe('CONFIRMED');
    expect(ctx.db.reservations.get(ctx.reservationId)?.status).toBe('CONFIRMED');
    expect(ctx.db.seatsOf(ctx.eventId).every((s) => s.status === 'SOLD')).toBe(true);
  });

  it('recusado → CANCELLED e assentos AVAILABLE', async () => {
    const ctx = setup(() => Promise.resolve('DECLINED'));
    await expect(ctx.process.execute(ctx.reservationId)).resolves.toBe('CANCELLED');
    expect(ctx.db.reservations.get(ctx.reservationId)).toMatchObject({
      status: 'CANCELLED',
      cancellationReason: 'PAYMENT_DECLINED',
    });
    expect(
      ctx.db
        .seatsOf(ctx.eventId)
        .every((s) => s.status === 'AVAILABLE' && s.reservationId === null),
    ).toBe(true);
  });

  it('mensagem duplicada (at-least-once) não cobra nem liquida de novo', async () => {
    const ctx = setup();
    await ctx.process.execute(ctx.reservationId);
    await expect(ctx.process.execute(ctx.reservationId)).resolves.toBe('ALREADY_SETTLED');
    expect(ctx.gateway.calls).toBe(1);
  });

  it('falha transitória propaga para o consumidor decidir o retry', async () => {
    const ctx = setup(() => Promise.reject(new TransientPaymentError()));
    await expect(ctx.process.execute(ctx.reservationId)).rejects.toBeInstanceOf(
      TransientPaymentError,
    );
    expect(ctx.db.reservations.get(ctx.reservationId)?.status).toBe('PENDING');
  });

  it('hold já expirado → cancela sem chamar o gateway', async () => {
    const ctx = setup();
    ctx.clock.advance(61_000);
    await expect(ctx.process.execute(ctx.reservationId)).resolves.toBe('EXPIRED');
    expect(ctx.gateway.calls).toBe(0);
    expect(ctx.db.reservations.get(ctx.reservationId)?.cancellationReason).toBe('HOLD_EXPIRED');
  });

  it('reserva inexistente é descartada (ack) sem erro', async () => {
    const ctx = setup();
    await expect(ctx.process.execute(newId())).resolves.toBe('NOT_FOUND');
  });

  it('pagamento aprovado após expiração concorrente perde a corrida (sem reabrir assentos)', async () => {
    let release!: () => void;
    let charging!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const gatewayCalled = new Promise<void>((resolve) => (charging = resolve));
    const ctx = setup(async () => {
      charging();
      await gate;
      return 'APPROVED';
    });
    const processing = ctx.process.execute(ctx.reservationId);
    await gatewayCalled; // o gateway está "processando" quando o hold expira
    ctx.clock.advance(61_000);
    await expect(ctx.expire.execute(10)).resolves.toBe(1);
    release();
    await expect(processing).resolves.toBe('LOST_RACE');
    expect(ctx.db.reservations.get(ctx.reservationId)?.status).toBe('CANCELLED');
    expect(ctx.db.seatsOf(ctx.eventId).every((s) => s.status === 'AVAILABLE')).toBe(true);
  });
});

describe('ExpireReservationsUseCase', () => {
  it('só cancela holds vencidos e libera os assentos', async () => {
    const ctx = setup();
    await expect(ctx.expire.execute(10)).resolves.toBe(0);
    ctx.clock.advance(60_000);
    await expect(ctx.expire.execute(10)).resolves.toBe(1);
    expect(ctx.db.reservations.get(ctx.reservationId)?.status).toBe('CANCELLED');
    expect(ctx.db.seatsOf(ctx.eventId).every((s) => s.status === 'AVAILABLE')).toBe(true);
    await expect(ctx.expire.execute(10)).resolves.toBe(0);
  });
});
