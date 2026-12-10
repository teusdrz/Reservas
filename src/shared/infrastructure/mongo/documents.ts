import type { ObjectId } from 'mongodb';
import type { ErrorCode } from '../../domain/error-codes';
import type { SeatStatus } from '../../../modules/events/domain/seat-status';
import type {
  CancellationReason,
  ReservationStatus,
} from '../../../modules/reservations/domain/reservation';

export const CollectionName = {
  events: 'events',
  seats: 'seats',
  reservations: 'reservations',
  idempotencyKeys: 'idempotency_keys',
  outbox: 'outbox',
} as const;

export interface EventDocument {
  _id: ObjectId;
  name: string;
  startsAt: Date;
  rows: number;
  seatsPerRow: number;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Um documento por assento: a unidade de concorrência é o assento, não o evento.
 * Isso evita "hot document" (todas as reservas de um show disputando o mesmo doc).
 */
export interface SeatDocument {
  _id?: ObjectId;
  eventId: ObjectId;
  seatId: string;
  row: number;
  number: number;
  status: SeatStatus;
  reservationId: ObjectId | null;
  updatedAt: Date;
}

export interface ReservationDocument {
  _id: ObjectId;
  eventId: ObjectId;
  seatIds: string[];
  status: ReservationStatus;
  idempotencyKey: string;
  cancellationReason: CancellationReason | null;
  createdAt: Date;
  updatedAt: Date;
  expiresAt: Date;
}

export type StoredOutcomeDocument =
  | { type: 'RESERVATION'; reservationId: string }
  | { type: 'ERROR'; code: ErrorCode; message: string };

export interface IdempotencyKeyDocument {
  /** A própria chave é o _id: unicidade garantida pelo índice primário, entre réplicas. */
  _id: string;
  fingerprint: string;
  state: 'IN_PROGRESS' | 'COMPLETED';
  ownerToken: string;
  leaseExpiresAt: Date;
  outcome: StoredOutcomeDocument | null;
  createdAt: Date;
  updatedAt: Date;
  /** Índice TTL remove registros antigos automaticamente. */
  expiresAt: Date;
}

export interface OutboxDocument {
  _id: ObjectId;
  type: string;
  aggregateId: string;
  exchange: string;
  routingKey: string;
  payload: string;
  /** Contexto W3C (traceparent/tracestate) capturado na requisição HTTP de origem. */
  traceCarrier: Record<string, string>;
  status: 'PENDING' | 'PUBLISHED';
  attempts: number;
  availableAt: Date;
  createdAt: Date;
  claimedBy: string | null;
  publishedAt?: Date;
  lastError?: string;
}
