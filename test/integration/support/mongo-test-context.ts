import { randomBytes } from 'node:crypto';
import { MongoClient } from 'mongodb';
import { type AppConfig, loadConfig } from '../../../src/config/app-config';
import { CreateEventUseCase } from '../../../src/modules/events/application/create-event.use-case';
import { MongoEventRepository } from '../../../src/modules/events/infrastructure/mongo-event.repository';
import { MongoSeatInventoryRepository } from '../../../src/modules/events/infrastructure/mongo-seat-inventory.repository';
import { CreateReservationUseCase } from '../../../src/modules/reservations/application/create-reservation.use-case';
import { MongoIdempotencyStore } from '../../../src/modules/reservations/infrastructure/mongo-idempotency.store';
import { MongoReservationRepository } from '../../../src/modules/reservations/infrastructure/mongo-reservation.repository';
import { NoopBusinessTelemetry } from '../../../src/shared/application/business-telemetry';
import { SystemClock } from '../../../src/shared/domain/clock';
import { MongoCollections } from '../../../src/shared/infrastructure/mongo/mongo-collections';
import { ensureIndexes } from '../../../src/shared/infrastructure/mongo/mongo-indexes';
import { MongoTransactionRunner } from '../../../src/shared/infrastructure/mongo/transaction-runner';
import { MetricsRegistry } from '../../../src/shared/infrastructure/observability/metrics.registry';
import { RecordingOutboxDispatcher } from '../../support/in-memory';

/**
 * Contexto de integração: banco isolado por suíte (nome aleatório) sobre o MongoDB
 * real, com os adaptadores de produção (sem mocks de persistência).
 */
export interface MongoTestContext {
  readonly client: MongoClient;
  readonly config: AppConfig;
  readonly collections: MongoCollections;
  readonly transactions: MongoTransactionRunner;
  readonly metrics: MetricsRegistry;
  readonly events: MongoEventRepository;
  readonly seats: MongoSeatInventoryRepository;
  readonly reservations: MongoReservationRepository;
  readonly idempotency: MongoIdempotencyStore;
  readonly outbox: RecordingOutboxDispatcher;
  readonly clock: SystemClock;
  readonly createEvent: CreateEventUseCase;
  readonly createReservation: CreateReservationUseCase;
  dispose(): Promise<void>;
}

export async function createMongoTestContext(
  env: Record<string, string> = {},
): Promise<MongoTestContext> {
  const url = process.env.MONGO_URL;
  if (!url) throw new Error('MONGO_URL não definido (globalSetup não subiu o MongoDB)');

  const config = loadConfig({ ...env });
  const client = await new MongoClient(url, { writeConcern: { w: 'majority' } }).connect();
  const db = client.db(`it_${randomBytes(6).toString('hex')}`);
  const collections = new MongoCollections(db);
  await ensureIndexes(collections);

  const metrics = new MetricsRegistry(config);
  const transactions = new MongoTransactionRunner(client, metrics);
  const clock = new SystemClock();
  const events = new MongoEventRepository(collections, transactions);
  const seats = new MongoSeatInventoryRepository(collections);
  const reservations = new MongoReservationRepository(collections, transactions);
  const idempotency = new MongoIdempotencyStore(collections, config);
  const outbox = new RecordingOutboxDispatcher();

  return {
    client,
    config,
    collections,
    transactions,
    metrics,
    events,
    seats,
    reservations,
    idempotency,
    outbox,
    clock,
    createEvent: new CreateEventUseCase(events, clock),
    createReservation: new CreateReservationUseCase(
      events,
      seats,
      reservations,
      idempotency,
      outbox,
      new NoopBusinessTelemetry(),
      clock,
      config,
    ),
    async dispose() {
      await db.dropDatabase();
      await client.close();
    },
  };
}
