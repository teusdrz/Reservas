import { ObjectId } from 'mongodb';
import type { OutboxDocument } from '../../shared/infrastructure/mongo/documents';
import { Topology } from '../../shared/infrastructure/messaging/topology';
import { captureTraceCarrier } from '../../shared/infrastructure/observability/tracing';

/**
 * Monta a mensagem da outbox. O contexto de trace da requisição HTTP é serializado
 * junto, para que o trace continue no worker mesmo se a publicação ocorrer depois
 * (pelo relay, em outra réplica).
 */
export function buildOutboxDocument(input: {
  type: string;
  aggregateId: string;
  payload: unknown;
  now: Date;
}): OutboxDocument {
  return {
    _id: new ObjectId(),
    type: input.type,
    aggregateId: input.aggregateId,
    exchange: Topology.exchange,
    routingKey: Topology.routingKey,
    payload: JSON.stringify(input.payload),
    traceCarrier: captureTraceCarrier(),
    status: 'PENDING',
    attempts: 0,
    availableAt: input.now,
    createdAt: input.now,
    claimedBy: null,
  };
}
