import type { MongoCollections } from './mongo-collections';

const ONE_DAY_SECONDS = 86_400;

/**
 * Índices declarados em código (idempotente: createIndexes com a mesma spec é no-op).
 * Cada índice existe por causa de uma consulta concreta — comentada ao lado.
 */
export async function ensureIndexes(collections: MongoCollections): Promise<void> {
  await Promise.all([
    collections.seats.createIndexes([
      // Unicidade física do assento + filtro de reserva/liquidação ({eventId, seatId: {$in}}).
      { key: { eventId: 1, seatId: 1 }, name: 'uniq_event_seat', unique: true },
      // GET /events/:id/seats em ordem natural (A1, A2, ..., A10) sem sort em memória.
      { key: { eventId: 1, row: 1, number: 1 }, name: 'event_seat_order' },
      // Contagem de inventário por status (agregação coberta pelo índice).
      { key: { eventId: 1, status: 1 }, name: 'event_status' },
    ]),
    collections.reservations.createIndexes([
      // Varredura de expiração: índice parcial só com PENDING (pequeno e quente).
      {
        key: { expiresAt: 1 },
        name: 'pending_by_expiry',
        partialFilterExpression: { status: 'PENDING' },
      },
      // Métrica "idade da reserva PENDING mais antiga" (alerta de reservas presas).
      {
        key: { createdAt: 1 },
        name: 'pending_by_creation',
        partialFilterExpression: { status: 'PENDING' },
      },
    ]),
    collections.idempotencyKeys.createIndexes([
      { key: { expiresAt: 1 }, name: 'ttl_expires_at', expireAfterSeconds: 0 },
    ]),
    collections.outbox.createIndexes([
      // Relay: próximas mensagens pendentes prontas para envio.
      {
        key: { availableAt: 1 },
        name: 'pending_by_available_at',
        partialFilterExpression: { status: 'PENDING' },
      },
      // Mensagens já publicadas são removidas após 1 dia (auditoria curta).
      { key: { publishedAt: 1 }, name: 'ttl_published_at', expireAfterSeconds: ONE_DAY_SECONDS },
    ]),
  ]);
}
