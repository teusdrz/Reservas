import { MongoOutboxStore } from '../../src/modules/outbox/mongo-outbox.store';
import { OutboxRelay } from '../../src/modules/outbox/outbox-relay.service';
import {
  MessagePublisher,
  type OutgoingMessage,
} from '../../src/shared/infrastructure/messaging/message-publisher';
import { type MongoTestContext, createMongoTestContext } from './support/mongo-test-context';

class RecordingPublisher extends MessagePublisher {
  readonly published: { exchange: string; routingKey: string; message: OutgoingMessage }[] = [];
  failNext = 0;

  publish(exchange: string, routingKey: string, message: OutgoingMessage): Promise<void> {
    if (this.failNext > 0) {
      this.failNext--;
      return Promise.reject(new Error('broker down'));
    }
    this.published.push({ exchange, routingKey, message });
    return Promise.resolve();
  }

  sendToQueue(): Promise<void> {
    return Promise.resolve();
  }
}

async function eventually(assertion: () => Promise<void>, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      await assertion();
      return;
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
}

describe('Transactional outbox (MongoDB real)', () => {
  let ctx: MongoTestContext;
  let store: MongoOutboxStore;

  beforeAll(async () => {
    ctx = await createMongoTestContext({ OUTBOX_POLL_INTERVAL_MS: '50', OUTBOX_LEASE_MS: '1000' });
    store = new MongoOutboxStore(ctx.collections);
  });

  afterAll(async () => {
    await ctx.dispose();
  });

  async function reservationWithOutbox() {
    const { event } = await ctx.createEvent.execute({
      name: 'Outbox',
      startsAt: '2027-03-10T20:00:00Z',
      rows: 1,
      seatsPerRow: 1,
    });
    const reservation = await ctx.createReservation.execute({
      eventId: event.id,
      seatIds: ['A1'],
      idempotencyKey: `outbox-${event.id}`,
    });
    return reservation;
  }

  it('a mensagem nasce na MESMA transação da reserva', async () => {
    const reservation = await reservationWithOutbox();
    const message = await ctx.collections.outbox.findOne({ aggregateId: reservation.id });
    expect(message).toMatchObject({
      status: 'PENDING',
      type: 'ReservationCreated',
      routingKey: 'reservation.created',
    });
    expect(JSON.parse(message!.payload)).toMatchObject({
      reservationId: reservation.id,
      version: 1,
    });
  });

  it('claim é exclusivo entre réplicas e volta a ficar disponível após o lease', async () => {
    const reservation = await reservationWithOutbox();
    const doc = await ctx.collections.outbox.findOne({ aggregateId: reservation.id });
    const id = doc!._id.toHexString();
    const now = new Date();

    const claims = await Promise.all([
      store.claimById(id, now, 1_000, 'replica-1'),
      store.claimById(id, now, 1_000, 'replica-2'),
      store.claimById(id, now, 1_000, 'replica-3'),
    ]);
    expect(claims.filter((claim) => claim !== null)).toHaveLength(1);
    await expect(
      store.claimById(id, new Date(now.getTime() + 500), 1_000, 'r'),
    ).resolves.toBeNull();
    await expect(
      store.claimById(id, new Date(now.getTime() + 1_001), 1_000, 'r'),
    ).resolves.not.toBeNull();
  });

  it('relay publica pendências (ex.: processo caiu entre commit e publish) e marca PUBLISHED', async () => {
    const reservation = await reservationWithOutbox();
    const publisher = new RecordingPublisher();
    publisher.failNext = 1; // primeira tentativa falha: deve reagendar e tentar de novo
    const relay = new OutboxRelay(store, publisher, ctx.metrics, ctx.clock, ctx.config);

    relay.onApplicationBootstrap();
    try {
      await eventually(async () => {
        const doc = await ctx.collections.outbox.findOne({ aggregateId: reservation.id });
        expect(doc?.status).toBe('PUBLISHED');
      }, 20_000);
    } finally {
      await relay.beforeApplicationShutdown();
    }

    const sent = publisher.published.find((entry) =>
      entry.message.body.toString().includes(reservation.id),
    );
    expect(sent).toMatchObject({ exchange: 'reservations', routingKey: 'reservation.created' });
    expect(sent?.message.headers['x-attempt']).toBe(1);
  });
});
