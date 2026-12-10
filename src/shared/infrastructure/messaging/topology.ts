import type { Channel } from 'amqplib';

/**
 * Topologia RabbitMQ (declarada de forma idempotente por API e worker):
 *
 *   [reservations] (topic) --reservation.created--> payments.reservation-created (quorum)
 *        │  falha transitória → retry.<N>ms (TTL) → volta para a fila principal
 *        └─ tentativas esgotadas / mensagem venenosa → payments.reservation-created.dlq
 *
 * - Quorum queue: replicada (Raft) em cluster e com `x-delivery-limit`, que protege
 *   contra mensagens que derrubam o consumidor em loop (poison messages).
 * - Retry por filas com TTL fixo por fila (o nome contém o atraso), evitando o
 *   problema de head-of-line blocking do TTL por mensagem.
 */
export const Topology = {
  exchange: 'reservations',
  routingKey: 'reservation.created',
  paymentsQueue: 'payments.reservation-created',
  deadLetterQueue: 'payments.reservation-created.dlq',
  deliveryLimit: 10,
  retryQueue: (delayMs: number): string => `payments.reservation-created.retry.${delayMs}ms`,
} as const;

export async function assertTopology(
  channel: Channel,
  retryDelaysMs: readonly number[],
): Promise<void> {
  await channel.assertExchange(Topology.exchange, 'topic', { durable: true });
  await channel.assertQueue(Topology.deadLetterQueue, {
    durable: true,
    arguments: { 'x-queue-type': 'quorum' },
  });
  await channel.assertQueue(Topology.paymentsQueue, {
    durable: true,
    arguments: {
      'x-queue-type': 'quorum',
      'x-delivery-limit': Topology.deliveryLimit,
      'x-dead-letter-exchange': '',
      'x-dead-letter-routing-key': Topology.deadLetterQueue,
    },
  });
  await channel.bindQueue(Topology.paymentsQueue, Topology.exchange, Topology.routingKey);
  for (const delayMs of retryDelaysMs) {
    await channel.assertQueue(Topology.retryQueue(delayMs), {
      durable: true,
      arguments: {
        'x-message-ttl': delayMs,
        'x-dead-letter-exchange': '',
        'x-dead-letter-routing-key': Topology.paymentsQueue,
      },
    });
  }
}
