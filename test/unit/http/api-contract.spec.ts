/**
 * Teste de contrato HTTP: sobe o ApiModule REAL (controllers, pipes, filtros, DI e
 * middlewares de produção) trocando apenas os adaptadores de I/O por versões em
 * memória. Valida status, cabeçalhos e formato de erro do contrato da API.
 */
import { type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { ApiModule } from '../../../src/apps/api/api.module';
import { configureApiApplication } from '../../../src/apps/api/bootstrap';
import {
  EventRepository,
  SeatInventoryRepository,
} from '../../../src/modules/events/application/ports';
import { MongoOutboxStore } from '../../../src/modules/outbox/mongo-outbox.store';
import {
  IdempotencyStore,
  OutboxDispatcher,
  ReservationRepository,
} from '../../../src/modules/reservations/application/ports';
import { MessagePublisher } from '../../../src/shared/infrastructure/messaging/message-publisher';
import { RabbitMqConnection } from '../../../src/shared/infrastructure/messaging/rabbitmq.connection';
import { MONGO_CLIENT, MONGO_DB } from '../../../src/shared/infrastructure/mongo/mongo.tokens';
import { MetricsServer } from '../../../src/shared/infrastructure/observability/metrics-server';
import {
  InMemoryDatabase,
  InMemoryEventRepository,
  InMemoryIdempotencyStore,
  InMemoryReservationRepository,
  InMemorySeatInventoryRepository,
  RecordingOutboxDispatcher,
} from '../../support/in-memory';

const fakeDb = {
  collection: () => ({ createIndexes: () => Promise.resolve([]) }),
  command: () => Promise.resolve({ ok: 1 }),
};
const fakeClient = { db: () => fakeDb, close: () => Promise.resolve(), startSession: () => ({}) };

describe('API HTTP contract', () => {
  let app: INestApplication;
  let db: InMemoryDatabase;

  beforeAll(async () => {
    db = new InMemoryDatabase();
    const moduleRef = await Test.createTestingModule({ imports: [ApiModule] })
      .overrideProvider(MONGO_CLIENT)
      .useValue(fakeClient)
      .overrideProvider(MONGO_DB)
      .useValue(fakeDb)
      .overrideProvider(RabbitMqConnection)
      .useValue({ isConnected: () => true, register: () => Promise.resolve() })
      .overrideProvider(MessagePublisher)
      .useValue({ publish: () => Promise.resolve(), sendToQueue: () => Promise.resolve() })
      .overrideProvider(MetricsServer)
      .useValue({ route: () => undefined })
      .overrideProvider(MongoOutboxStore)
      .useValue({
        claimNext: () => Promise.resolve(null),
        claimById: () => Promise.resolve(null),
        countPending: () => Promise.resolve(0),
      })
      .overrideProvider(EventRepository)
      .useValue(new InMemoryEventRepository(db))
      .overrideProvider(SeatInventoryRepository)
      .useValue(new InMemorySeatInventoryRepository(db))
      .overrideProvider(ReservationRepository)
      .useValue(new InMemoryReservationRepository(db))
      .overrideProvider(IdempotencyStore)
      .useValue(new InMemoryIdempotencyStore(db))
      .overrideProvider(OutboxDispatcher)
      .useValue(new RecordingOutboxDispatcher())
      .compile();

    app = moduleRef.createNestApplication({ bodyParser: false });
    configureApiApplication(app);
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  const http = () => request(app.getHttpServer());

  async function createEvent(body: Record<string, unknown> = {}) {
    const response = await http()
      .post('/events')
      .send({
        name: 'Show de Abertura',
        startsAt: '2027-03-10T20:00:00Z',
        rows: 10,
        seatsPerRow: 20,
        ...body,
      })
      .expect(201);
    return response.body as { id: string; version: number };
  }

  function expectError(body: unknown, code: string): void {
    expect(body).toEqual({ code, message: expect.any(String) });
  }

  describe('POST /events', () => {
    it('cria o evento com ETag e corpo do contrato', async () => {
      const response = await http()
        .post('/events')
        .send({
          name: 'Show de Abertura',
          startsAt: '2027-03-10T20:00:00Z',
          rows: 10,
          seatsPerRow: 20,
        })
        .expect(201);

      expect(response.headers.etag).toBe('"1"');
      expect(response.headers.location).toBe(`/events/${response.body.id}`);
      expect(response.body).toEqual({
        id: expect.stringMatching(/^[a-f0-9]{24}$/),
        name: 'Show de Abertura',
        startsAt: '2027-03-10T20:00:00Z',
        version: 1,
        seats: { total: 200, available: 200, held: 0, sold: 0 },
      });
    });

    it.each([
      [{ rows: 0 }],
      [{ rows: 27 }],
      [{ seatsPerRow: 101 }],
      [{ rows: '10' }],
      [{ rows: 2.5 }],
      [{ name: '' }],
      [{ startsAt: 'amanhã' }],
      [{ startsAt: '2027-02-30T20:00:00Z' }],
      [{ unexpected: true }],
    ])('dados inválidos → 400 (%j)', async (override) => {
      const response = await http()
        .post('/events')
        .send({
          name: 'Show',
          startsAt: '2027-03-10T20:00:00Z',
          rows: 10,
          seatsPerRow: 20,
          ...override,
        })
        .expect(400);
      expectError(response.body, 'VALIDATION_ERROR');
    });

    it('JSON malformado → 400 no formato padrão', async () => {
      const response = await http()
        .post('/events')
        .set('Content-Type', 'application/json')
        .send('{"name":')
        .expect(400);
      expectError(response.body, 'VALIDATION_ERROR');
    });

    it('corpo acima do limite → 413', async () => {
      const response = await http()
        .post('/events')
        .send({
          name: 'x'.repeat(20_000),
          startsAt: '2027-03-10T20:00:00Z',
          rows: 1,
          seatsPerRow: 1,
        })
        .expect(413);
      expectError(response.body, 'PAYLOAD_TOO_LARGE');
    });
  });

  describe('GET /events/:id', () => {
    it('devolve o evento com ETag da versão atual', async () => {
      const event = await createEvent();
      const response = await http().get(`/events/${event.id}`).expect(200);
      expect(response.headers.etag).toBe('"1"');
      expect(response.body.seats).toEqual({ total: 200, available: 200, held: 0, sold: 0 });
    });

    it.each(['ffffffffffffffffffffffff', 'nao-e-um-id'])(
      'evento inexistente → 404 (%s)',
      async (id) => {
        const response = await http().get(`/events/${id}`).expect(404);
        expectError(response.body, 'EVENT_NOT_FOUND');
      },
    );
  });

  describe('PATCH /events/:id', () => {
    it('sem If-Match → 428', async () => {
      const event = await createEvent();
      const response = await http().patch(`/events/${event.id}`).send({ name: 'Novo' }).expect(428);
      expectError(response.body, 'PRECONDITION_REQUIRED');
    });

    it('com If-Match atual → 200 com nova versão e ETag; versão antiga → 412', async () => {
      const event = await createEvent();
      const ok = await http()
        .patch(`/events/${event.id}`)
        .set('If-Match', '"1"')
        .send({ name: 'Novo nome', startsAt: '2027-04-01T21:30:00Z' })
        .expect(200);
      expect(ok.headers.etag).toBe('"2"');
      expect(ok.body).toMatchObject({
        name: 'Novo nome',
        startsAt: '2027-04-01T21:30:00Z',
        version: 2,
      });

      const stale = await http()
        .patch(`/events/${event.id}`)
        .set('If-Match', '"1"')
        .send({ name: 'Outro' })
        .expect(412);
      expectError(stale.body, 'VERSION_MISMATCH');
    });

    it.each([[{}], [{ rows: 5 }], [{ name: 123 }]])('corpo inválido → 400 (%j)', async (body) => {
      const event = await createEvent();
      const response = await http()
        .patch(`/events/${event.id}`)
        .set('If-Match', '"1"')
        .send(body)
        .expect(400);
      expectError(response.body, 'VALIDATION_ERROR');
    });

    it('evento inexistente → 404', async () => {
      await http()
        .patch('/events/ffffffffffffffffffffffff')
        .set('If-Match', '"1"')
        .send({ name: 'x' })
        .expect(404);
    });
  });

  describe('GET /events/:id/seats', () => {
    it('devolve o mapa em ordem natural', async () => {
      const event = await createEvent({ rows: 2, seatsPerRow: 12 });
      const response = await http().get(`/events/${event.id}/seats`).expect(200);
      expect(response.body).toHaveLength(24);
      expect(response.body[0]).toEqual({ id: 'A1', status: 'AVAILABLE', reservationId: null });
      expect(response.body[9].id).toBe('A10');
      expect(response.body[12].id).toBe('B1');
    });

    it('evento inexistente → 404', async () => {
      await http().get('/events/ffffffffffffffffffffffff/seats').expect(404);
    });
  });

  describe('POST /events/:id/reservations', () => {
    const reserve = (eventId: string, seatIds: unknown, key?: string) => {
      const call = http().post(`/events/${eventId}/reservations`).send({ seatIds });
      return key === undefined ? call : call.set('Idempotency-Key', key);
    };

    it('cria a reserva PENDING e segura os assentos (sem mudar a versão do evento)', async () => {
      const event = await createEvent();
      const response = await reserve(event.id, ['B7', 'B8'], 'key-1').expect(201);
      expect(response.body).toEqual({
        id: expect.stringMatching(/^[a-f0-9]{24}$/),
        eventId: event.id,
        seatIds: ['B7', 'B8'],
        status: 'PENDING',
        createdAt: expect.stringMatching(/Z$/),
        updatedAt: expect.stringMatching(/Z$/),
      });

      const seats = await http().get(`/events/${event.id}/seats`).expect(200);
      const b7 = (seats.body as { id: string }[]).find((seat) => seat.id === 'B7');
      expect(b7).toEqual({ id: 'B7', status: 'HELD', reservationId: response.body.id });

      const current = await http().get(`/events/${event.id}`).expect(200);
      expect(current.headers.etag).toBe('"1"');
      expect(current.body.seats).toEqual({ total: 200, available: 198, held: 2, sold: 0 });
    });

    it('sem Idempotency-Key → 400', async () => {
      const event = await createEvent();
      const response = await reserve(event.id, ['A1']).expect(400);
      expectError(response.body, 'VALIDATION_ERROR');
    });

    it('mesma chave e mesmo corpo → 201 com a mesma reserva', async () => {
      const event = await createEvent();
      const first = await reserve(event.id, ['C1'], 'same').expect(201);
      const second = await reserve(event.id, ['C1'], 'same').expect(201);
      expect(second.body.id).toBe(first.body.id);
    });

    it('mesma chave com corpo diferente → 422', async () => {
      const event = await createEvent();
      await reserve(event.id, ['C2'], 'reused').expect(201);
      const response = await reserve(event.id, ['C3'], 'reused').expect(422);
      expectError(response.body, 'IDEMPOTENCY_KEY_REUSED');
    });

    it('assento indisponível → 409 e nenhum assento reservado', async () => {
      const event = await createEvent();
      await reserve(event.id, ['D2'], 'a').expect(201);
      const response = await reserve(event.id, ['D1', 'D2'], 'b').expect(409);
      expect(response.body).toEqual({
        code: 'SEAT_UNAVAILABLE',
        message: 'Assento D2 indisponível',
      });

      const seats = await http().get(`/events/${event.id}/seats`).expect(200);
      expect(
        (seats.body as { id: string; status: string }[]).find((seat) => seat.id === 'D1')?.status,
      ).toBe('AVAILABLE');
    });

    it.each([
      [[]],
      [['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7']],
      [['A1', 'A1']],
      [['K1']],
      [['A21']],
      [[1]],
      ['A1'],
    ])('pedido inválido → 400 (%j)', async (seatIds) => {
      const event = await createEvent();
      const response = await reserve(event.id, seatIds, 'invalid').expect(400);
      expectError(response.body, 'VALIDATION_ERROR');
    });

    it('evento inexistente → 404', async () => {
      const response = await reserve('ffffffffffffffffffffffff', ['A1'], 'k').expect(404);
      expectError(response.body, 'EVENT_NOT_FOUND');
    });
  });

  describe('GET /reservations/:id', () => {
    it('devolve a reserva com o status atual', async () => {
      const event = await createEvent();
      const created = await http()
        .post(`/events/${event.id}/reservations`)
        .set('Idempotency-Key', 'get-me')
        .send({ seatIds: ['E1'] })
        .expect(201);
      const response = await http().get(`/reservations/${created.body.id}`).expect(200);
      expect(response.body).toEqual(created.body);
    });

    it('inexistente → 404', async () => {
      const response = await http().get('/reservations/ffffffffffffffffffffffff').expect(404);
      expectError(response.body, 'RESERVATION_NOT_FOUND');
    });
  });

  describe('infra', () => {
    it('health: live e ready', async () => {
      await http().get('/health/live').expect(200, { status: 'ok' });
      const ready = await http().get('/health/ready').expect(200);
      expect(ready.body).toEqual({
        status: 'ok',
        checks: { mongodb: 'up', rabbitmq: 'up', lifecycle: 'up' },
      });
    });

    it('rota desconhecida → 404 no formato padrão', async () => {
      const response = await http().get('/nao-existe').expect(404);
      expectError(response.body, 'NOT_FOUND');
    });

    it('propaga X-Request-Id e não expõe X-Powered-By', async () => {
      const response = await http().get('/health/live').set('X-Request-Id', 'abc-123').expect(200);
      expect(response.headers['x-request-id']).toBe('abc-123');
      expect(response.headers['x-powered-by']).toBeUndefined();
    });
  });
});
