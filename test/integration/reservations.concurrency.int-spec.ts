import { ObjectId } from 'mongodb';
import { SeatUnavailableError } from '../../src/shared/domain/errors';
import { type MongoTestContext, createMongoTestContext } from './support/mongo-test-context';

/**
 * Teste de concorrência principal: dezenas de pedidos simultâneos e sobrepostos
 * contra o MongoDB real. Verifica os invariantes de negócio no estado final.
 */
describe('Reserva de assentos sob concorrência (MongoDB real)', () => {
  let ctx: MongoTestContext;

  beforeAll(async () => {
    ctx = await createMongoTestContext();
  });

  afterAll(async () => {
    await ctx.dispose();
  });

  it('nenhum assento em duas reservas; tudo-ou-nada; estado final consistente', async () => {
    const { event } = await ctx.createEvent.execute({
      name: 'Disputa',
      startsAt: '2027-03-10T20:00:00Z',
      rows: 1,
      seatsPerRow: 8,
    });

    // 60 pedidos sobrepostos (janelas deslizantes de 1 a 3 assentos), chaves distintas.
    const requests = Array.from({ length: 60 }, (_, i) => {
      const start = (i % 8) + 1;
      const size = (i % 3) + 1;
      const seatIds = Array.from({ length: size }, (_, k) => `A${((start + k - 1) % 8) + 1}`);
      return { seatIds, idempotencyKey: `race-${i}` };
    });

    const outcomes = await Promise.allSettled(
      requests.map((request) => ctx.createReservation.execute({ eventId: event.id, ...request })),
    );

    const unexpected = outcomes.filter(
      (outcome) =>
        outcome.status === 'rejected' && !(outcome.reason instanceof SeatUnavailableError),
    );
    expect(unexpected).toEqual([]);

    const winners = outcomes.flatMap((outcome) =>
      outcome.status === 'fulfilled' ? [outcome.value] : [],
    );
    expect(winners.length).toBeGreaterThan(0);

    // 1) Nenhum assento em duas reservas vencedoras.
    const claimed = winners.flatMap((reservation) => reservation.seatIds);
    expect(new Set(claimed).size).toBe(claimed.length);

    // 2) Tudo-ou-nada: cada vencedora segura TODOS os seus assentos, perdedoras nenhum.
    const seats = await ctx.collections.seats.find({ eventId: new ObjectId(event.id) }).toArray();
    for (const reservation of winners) {
      for (const seatId of reservation.seatIds) {
        const seat = seats.find((candidate) => candidate.seatId === seatId);
        expect(seat).toMatchObject({ status: 'HELD' });
        expect(seat?.reservationId?.toHexString()).toBe(reservation.id);
      }
    }
    const held = seats.filter((seat) => seat.status === 'HELD');
    expect(held).toHaveLength(claimed.length);

    // 3) Banco consistente: uma reserva e uma mensagem de outbox por vencedora.
    await expect(ctx.collections.reservations.countDocuments()).resolves.toBe(winners.length);
    await expect(
      ctx.collections.outbox.countDocuments({ type: 'ReservationCreated' }),
    ).resolves.toBe(winners.length);
  });

  it('pedidos idênticos com chaves diferentes: exatamente um vence', async () => {
    const { event } = await ctx.createEvent.execute({
      name: 'Mesmo assento',
      startsAt: '2027-03-10T20:00:00Z',
      rows: 1,
      seatsPerRow: 2,
    });
    const outcomes = await Promise.allSettled(
      Array.from({ length: 30 }, (_, i) =>
        ctx.createReservation.execute({
          eventId: event.id,
          seatIds: ['A1', 'A2'],
          idempotencyKey: `same-${i}`,
        }),
      ),
    );
    expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
    expect(
      outcomes.every(
        (outcome) =>
          outcome.status === 'fulfilled' || outcome.reason instanceof SeatUnavailableError,
      ),
    ).toBe(true);
  });
});
