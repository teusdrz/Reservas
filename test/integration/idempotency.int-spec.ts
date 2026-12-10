import { ErrorCode } from '../../src/shared/domain/error-codes';
import { type MongoTestContext, createMongoTestContext } from './support/mongo-test-context';

describe('Idempotência distribuída (MongoDB real)', () => {
  let ctx: MongoTestContext;
  let eventId: string;

  beforeAll(async () => {
    ctx = await createMongoTestContext({ IDEMPOTENCY_WAIT_TIMEOUT_MS: '5000' });
    const { event } = await ctx.createEvent.execute({
      name: 'Idempotência',
      startsAt: '2027-03-10T20:00:00Z',
      rows: 2,
      seatsPerRow: 10,
    });
    eventId = event.id;
  });

  afterAll(async () => {
    await ctx.dispose();
  });

  it('reenvios PARALELOS com a mesma chave criam uma única reserva', async () => {
    const results = await Promise.allSettled(
      Array.from({ length: 15 }, () =>
        ctx.createReservation.execute({
          eventId,
          seatIds: ['A1', 'A2'],
          idempotencyKey: 'parallel-key',
        }),
      ),
    );
    const ids = results.flatMap((result) =>
      result.status === 'fulfilled' ? [result.value.id] : [],
    );
    const rejected = results.filter((result) => result.status === 'rejected');
    // Contrato: 201 com a mesma reserva, ou 409 IN_PROGRESS se a espera estourar.
    for (const result of rejected) {
      expect(result.reason).toMatchObject({ code: ErrorCode.IDEMPOTENCY_KEY_IN_PROGRESS });
    }
    expect(new Set(ids).size).toBe(1);
    await expect(
      ctx.collections.reservations.countDocuments({ idempotencyKey: 'parallel-key' }),
    ).resolves.toBe(1);
  });

  it('reenvio SEQUENCIAL devolve a mesma reserva', async () => {
    const first = await ctx.createReservation.execute({
      eventId,
      seatIds: ['B1'],
      idempotencyKey: 'seq-key',
    });
    const second = await ctx.createReservation.execute({
      eventId,
      seatIds: ['B1'],
      idempotencyKey: 'seq-key',
    });
    expect(second.id).toBe(first.id);
  });

  it('mesma chave com corpo diferente → 422', async () => {
    await ctx.createReservation.execute({ eventId, seatIds: ['B2'], idempotencyKey: 'body-key' });
    await expect(
      ctx.createReservation.execute({ eventId, seatIds: ['B3'], idempotencyKey: 'body-key' }),
    ).rejects.toMatchObject({ code: ErrorCode.IDEMPOTENCY_KEY_REUSED });
  });

  it('fencing: lease assumido por outra réplica impede o commit do dono antigo', async () => {
    const now = new Date();
    await ctx.idempotency.tryAcquire({
      key: 'fenced',
      fingerprint: 'fp',
      ownerToken: 'old-owner',
      leaseExpiresAt: new Date(now.getTime() - 1),
      now,
    });
    await expect(
      ctx.idempotency.takeOver(
        'fenced',
        'old-owner',
        'new-owner',
        new Date(now.getTime() + 10_000),
      ),
    ).resolves.toBe(true);
    await expect(
      ctx.idempotency.takeOver('fenced', 'old-owner', 'third', new Date()),
    ).resolves.toBe(false);
    await expect(
      ctx.idempotency.complete(
        'fenced',
        'old-owner',
        { type: 'ERROR', code: 'SEAT_UNAVAILABLE', message: 'x' },
        now,
      ),
    ).resolves.toBe(false);
  });

  it('registros têm expiração (índice TTL)', async () => {
    const record = await ctx.collections.idempotencyKeys.findOne({ _id: 'seq-key' });
    expect(record?.expiresAt.getTime()).toBeGreaterThan(Date.now());
    const indexes = await ctx.collections.idempotencyKeys.indexes();
    expect(indexes.find((index) => index.name === 'ttl_expires_at')?.expireAfterSeconds).toBe(0);
  });
});
