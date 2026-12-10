import { SeatLayout } from '../../src/modules/events/domain/seat-layout';
import { type MongoTestContext, createMongoTestContext } from './support/mongo-test-context';

describe('MongoEventRepository (MongoDB real)', () => {
  let ctx: MongoTestContext;

  beforeAll(async () => {
    ctx = await createMongoTestContext();
  });

  afterAll(async () => {
    await ctx.dispose();
  });

  it('cria evento e todos os assentos atomicamente, em ordem natural', async () => {
    const { event, inventory } = await ctx.createEvent.execute({
      name: 'Show',
      startsAt: '2027-03-10T20:00:00Z',
      rows: 3,
      seatsPerRow: 12,
    });
    expect(inventory).toEqual({ total: 36, available: 36, held: 0, sold: 0 });
    await expect(ctx.seats.inventoryOf(event.id)).resolves.toEqual(inventory);

    const map = await ctx.seats.seatMapOf(event.id);
    expect(map.map((seat) => seat.id).slice(8, 13)).toEqual(['A9', 'A10', 'A11', 'A12', 'B1']);
    expect(map.every((seat) => seat.status === 'AVAILABLE' && seat.reservationId === null)).toBe(
      true,
    );
  });

  it('impede assento duplicado no mesmo evento (índice único)', async () => {
    const event = await ctx.events.create({
      name: 'Dup',
      startsAt: new Date(),
      layout: SeatLayout.create(1, 1),
      now: new Date(),
    });
    const [seat] = await ctx.collections.seats.find({ seatId: 'A1' }).toArray();
    await expect(
      ctx.collections.seats.insertOne({ ...seat!, _id: undefined, eventId: seat!.eventId }),
    ).rejects.toMatchObject({ code: 11000 });
    expect(event.version).toBe(1);
  });

  it('CONCORRÊNCIA: 25 edições simultâneas com a mesma versão → exatamente uma vence', async () => {
    const { event } = await ctx.createEvent.execute({
      name: 'Original',
      startsAt: '2027-03-10T20:00:00Z',
      rows: 1,
      seatsPerRow: 1,
    });

    const results = await Promise.all(
      Array.from({ length: 25 }, (_, i) =>
        ctx.events.updateIfVersion(event.id, 1, { name: `Edição ${i}` }, new Date()),
      ),
    );

    const winners = results.filter((result) => result !== null);
    expect(winners).toHaveLength(1);
    const stored = await ctx.events.findById(event.id);
    expect(stored).toMatchObject({ version: 2, name: winners[0]?.name });
  });
});
