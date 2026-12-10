import { loadConfig } from '../../../src/config/app-config';
import { CreateEventUseCase } from '../../../src/modules/events/application/create-event.use-case';
import { CreateReservationUseCase } from '../../../src/modules/reservations/application/create-reservation.use-case';
import { NoopBusinessTelemetry } from '../../../src/shared/application/business-telemetry';
import { ErrorCode } from '../../../src/shared/domain/error-codes';
import { MutableClock } from '../../support/clock';
import {
  InMemoryDatabase,
  InMemoryEventRepository,
  InMemoryIdempotencyStore,
  InMemoryReservationRepository,
  InMemorySeatInventoryRepository,
  RecordingOutboxDispatcher,
} from '../../support/in-memory';

function setup(env: Record<string, string> = {}) {
  const db = new InMemoryDatabase();
  const clock = new MutableClock();
  const config = loadConfig({ IDEMPOTENCY_WAIT_TIMEOUT_MS: '150', ...env });
  const events = new InMemoryEventRepository(db);
  const idempotency = new InMemoryIdempotencyStore(db);
  const outbox = new RecordingOutboxDispatcher();
  const useCase = new CreateReservationUseCase(
    events,
    new InMemorySeatInventoryRepository(db),
    new InMemoryReservationRepository(db),
    idempotency,
    outbox,
    new NoopBusinessTelemetry(),
    clock,
    config,
  );
  const createEvent = new CreateEventUseCase(events, clock);
  return { db, clock, useCase, outbox, idempotency, createEvent };
}

async function withEvent(ctx: ReturnType<typeof setup>) {
  const { event } = await ctx.createEvent.execute({
    name: 'Show',
    startsAt: '2027-03-10T20:00:00Z',
    rows: 2,
    seatsPerRow: 5,
  });
  return event.id;
}

describe('CreateReservationUseCase', () => {
  it('segura os assentos, cria PENDING e despacha a outbox', async () => {
    const ctx = setup();
    const eventId = await withEvent(ctx);

    const reservation = await ctx.useCase.execute({
      eventId,
      seatIds: ['A1', 'A2'],
      idempotencyKey: 'k1',
    });

    expect(reservation.status).toBe('PENDING');
    const held = ctx.db.seatsOf(eventId).filter((seat) => seat.status === 'HELD');
    expect(held.map((seat) => [seat.seatId, seat.reservationId])).toEqual([
      ['A1', reservation.id],
      ['A2', reservation.id],
    ]);
    expect(ctx.db.outbox).toHaveLength(1);
    expect(ctx.db.outbox[0]?.message).toMatchObject({
      type: 'ReservationCreated',
      reservationId: reservation.id,
    });
    expect(ctx.outbox.dispatched).toEqual([ctx.db.outbox[0]?.id]);
  });

  it('é tudo-ou-nada: um assento indisponível impede todos', async () => {
    const ctx = setup();
    const eventId = await withEvent(ctx);
    await ctx.useCase.execute({ eventId, seatIds: ['A2'], idempotencyKey: 'first' });

    await expect(
      ctx.useCase.execute({ eventId, seatIds: ['A1', 'A2', 'A3'], idempotencyKey: 'second' }),
    ).rejects.toMatchObject({
      code: ErrorCode.SEAT_UNAVAILABLE,
      message: 'Assento A2 indisponível',
    });

    const held = ctx.db.seatsOf(eventId).filter((seat) => seat.status === 'HELD');
    expect(held.map((seat) => seat.seatId)).toEqual(['A2']);
  });

  it('reenvio com a mesma chave e mesmo corpo devolve a MESMA reserva', async () => {
    const ctx = setup();
    const eventId = await withEvent(ctx);
    const first = await ctx.useCase.execute({ eventId, seatIds: ['B1'], idempotencyKey: 'retry' });
    const second = await ctx.useCase.execute({ eventId, seatIds: ['B1'], idempotencyKey: 'retry' });

    expect(second.id).toBe(first.id);
    expect(ctx.db.reservations.size).toBe(1);
    expect(ctx.db.outbox).toHaveLength(1);
  });

  it('reenvios em paralelo com a mesma chave convergem para uma única reserva', async () => {
    const ctx = setup();
    const eventId = await withEvent(ctx);
    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        ctx.useCase.execute({ eventId, seatIds: ['B2'], idempotencyKey: 'par' }),
      ),
    );
    expect(new Set(results.map((r) => r.id)).size).toBe(1);
    expect(ctx.db.reservations.size).toBe(1);
  });

  it('mesma chave com corpo diferente → 422 IDEMPOTENCY_KEY_REUSED', async () => {
    const ctx = setup();
    const eventId = await withEvent(ctx);
    await ctx.useCase.execute({ eventId, seatIds: ['A1'], idempotencyKey: 'k' });
    await expect(
      ctx.useCase.execute({ eventId, seatIds: ['A3'], idempotencyKey: 'k' }),
    ).rejects.toMatchObject({
      code: ErrorCode.IDEMPOTENCY_KEY_REUSED,
    });
  });

  it('erro de negócio também é idempotente: o reenvio recebe o mesmo 409', async () => {
    const ctx = setup();
    const eventId = await withEvent(ctx);
    await ctx.useCase.execute({ eventId, seatIds: ['A1'], idempotencyKey: 'winner' });
    const attempt = () =>
      ctx.useCase.execute({ eventId, seatIds: ['A1'], idempotencyKey: 'loser' });

    await expect(attempt()).rejects.toMatchObject({ code: ErrorCode.SEAT_UNAVAILABLE });
    await expect(attempt()).rejects.toMatchObject({ code: ErrorCode.SEAT_UNAVAILABLE });
    expect(ctx.db.idempotency.get('loser')?.outcome).toMatchObject({
      type: 'ERROR',
      code: 'SEAT_UNAVAILABLE',
    });
  });

  it('chave em processamento por outra réplica → 409 IDEMPOTENCY_KEY_IN_PROGRESS após o tempo de espera', async () => {
    const ctx = setup();
    const eventId = await withEvent(ctx);
    const { requestFingerprint } =
      await import('../../../src/modules/reservations/domain/idempotency');
    ctx.db.idempotency.set('busy', {
      key: 'busy',
      fingerprint: requestFingerprint(eventId, ['A1']),
      state: 'IN_PROGRESS',
      ownerToken: 'other-replica',
      leaseExpiresAt: new Date(ctx.clock.now().getTime() + 60_000),
      outcome: null,
    });

    await expect(
      ctx.useCase.execute({ eventId, seatIds: ['A1'], idempotencyKey: 'busy' }),
    ).rejects.toMatchObject({
      code: ErrorCode.IDEMPOTENCY_KEY_IN_PROGRESS,
    });
  });

  it('assume a chave quando o lease do dono anterior venceu (réplica caiu)', async () => {
    const ctx = setup();
    const eventId = await withEvent(ctx);
    const { requestFingerprint } =
      await import('../../../src/modules/reservations/domain/idempotency');
    ctx.db.idempotency.set('orphan', {
      key: 'orphan',
      fingerprint: requestFingerprint(eventId, ['A4']),
      state: 'IN_PROGRESS',
      ownerToken: 'crashed-replica',
      leaseExpiresAt: new Date(ctx.clock.now().getTime() - 1),
      outcome: null,
    });

    const reservation = await ctx.useCase.execute({
      eventId,
      seatIds: ['A4'],
      idempotencyKey: 'orphan',
    });
    expect(reservation.status).toBe('PENDING');
    expect(ctx.db.idempotency.get('orphan')?.state).toBe('COMPLETED');
  });

  it.each([
    [{ seatIds: ['A1'], idempotencyKey: undefined }, ErrorCode.VALIDATION_ERROR],
    [{ seatIds: ['A1', 'A1'], idempotencyKey: 'k' }, ErrorCode.VALIDATION_ERROR],
    [{ seatIds: ['Z1'], idempotencyKey: 'k' }, ErrorCode.VALIDATION_ERROR],
  ])('valida a requisição %j', async (input, code) => {
    const ctx = setup();
    const eventId = await withEvent(ctx);
    await expect(ctx.useCase.execute({ eventId, ...input })).rejects.toMatchObject({ code });
    expect(ctx.db.idempotency.size).toBe(0);
  });

  it('evento inexistente → 404', async () => {
    const ctx = setup();
    await expect(
      ctx.useCase.execute({ eventId: 'f'.repeat(24), seatIds: ['A1'], idempotencyKey: 'k' }),
    ).rejects.toMatchObject({ code: ErrorCode.EVENT_NOT_FOUND });
  });

  it('falha de infraestrutura libera a chave para nova tentativa', async () => {
    const ctx = setup();
    const eventId = await withEvent(ctx);
    const repository = (ctx.useCase as unknown as { reservations: InMemoryReservationRepository })
      .reservations;
    const spy = jest.spyOn(repository, 'placeHold').mockRejectedValueOnce(new Error('mongo down'));

    await expect(
      ctx.useCase.execute({ eventId, seatIds: ['B5'], idempotencyKey: 'flaky' }),
    ).rejects.toThrow('mongo down');
    expect(ctx.db.idempotency.has('flaky')).toBe(false);

    spy.mockRestore();
    const reservation = await ctx.useCase.execute({
      eventId,
      seatIds: ['B5'],
      idempotencyKey: 'flaky',
    });
    expect(reservation.status).toBe('PENDING');
  });
});
