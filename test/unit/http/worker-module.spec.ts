/**
 * Garante que o grafo de dependências do processo worker resolve (consumidor,
 * expiração, gateway, health), trocando apenas I/O externo por fakes.
 */
import { Test } from '@nestjs/testing';
import { WorkerModule } from '../../../src/apps/worker/worker.module';
import { ReservationRepository } from '../../../src/modules/reservations/application/ports';
import { MongoReservationRepository } from '../../../src/modules/reservations/infrastructure/mongo-reservation.repository';
import { HealthService } from '../../../src/shared/infrastructure/health/health.service';
import { MessagePublisher } from '../../../src/shared/infrastructure/messaging/message-publisher';
import { RabbitMqConnection } from '../../../src/shared/infrastructure/messaging/rabbitmq.connection';
import { MONGO_CLIENT, MONGO_DB } from '../../../src/shared/infrastructure/mongo/mongo.tokens';
import { MetricsServer } from '../../../src/shared/infrastructure/observability/metrics-server';
import { InMemoryDatabase, InMemoryReservationRepository } from '../../support/in-memory';

describe('WorkerModule', () => {
  it('resolve o grafo de DI e registra o consumidor no broker', async () => {
    const fakeDb = {
      collection: () => ({ createIndexes: () => Promise.resolve([]) }),
      command: () => Promise.resolve({ ok: 1 }),
    };
    const routes = new Map<string, unknown>();
    const register = jest.fn().mockResolvedValue(undefined);
    const reservations = Object.assign(new InMemoryReservationRepository(new InMemoryDatabase()), {
      countPending: () => Promise.resolve(0),
    });

    const moduleRef = await Test.createTestingModule({ imports: [WorkerModule] })
      .overrideProvider(MONGO_CLIENT)
      .useValue({ db: () => fakeDb, close: () => Promise.resolve() })
      .overrideProvider(MONGO_DB)
      .useValue(fakeDb)
      .overrideProvider(RabbitMqConnection)
      .useValue({ isConnected: () => true, register })
      .overrideProvider(MessagePublisher)
      .useValue({ publish: () => Promise.resolve(), sendToQueue: () => Promise.resolve() })
      .overrideProvider(MetricsServer)
      .useValue({ route: (path: string, handler: unknown) => routes.set(path, handler) })
      .overrideProvider(MongoReservationRepository)
      .useValue(reservations)
      .overrideProvider(ReservationRepository)
      .useValue(reservations)
      .compile();

    const app = moduleRef;
    await app.init();
    try {
      expect(register).toHaveBeenCalledTimes(1);
      expect([...routes.keys()]).toEqual(['/health/live', '/health/ready']);
      const readiness = await app.get(HealthService).readiness();
      // O consumidor ainda não recebeu um canal (broker fake): o worker não se declara pronto.
      expect(readiness.checks.consumer).toBe('down');
    } finally {
      await app.close();
    }
  });
});
