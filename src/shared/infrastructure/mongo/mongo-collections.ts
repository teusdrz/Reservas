import { Inject, Injectable } from '@nestjs/common';
import type { Collection, Db } from 'mongodb';
import {
  CollectionName,
  type EventDocument,
  type IdempotencyKeyDocument,
  type OutboxDocument,
  type ReservationDocument,
  type SeatDocument,
} from './documents';
import { MONGO_DB } from './mongo.tokens';

/** Acesso tipado às coleções (um único lugar conhece os nomes físicos). */
@Injectable()
export class MongoCollections {
  readonly events: Collection<EventDocument>;
  readonly seats: Collection<SeatDocument>;
  readonly reservations: Collection<ReservationDocument>;
  readonly idempotencyKeys: Collection<IdempotencyKeyDocument>;
  readonly outbox: Collection<OutboxDocument>;

  constructor(@Inject(MONGO_DB) db: Db) {
    this.events = db.collection<EventDocument>(CollectionName.events);
    this.seats = db.collection<SeatDocument>(CollectionName.seats);
    this.reservations = db.collection<ReservationDocument>(CollectionName.reservations);
    this.idempotencyKeys = db.collection<IdempotencyKeyDocument>(CollectionName.idempotencyKeys);
    this.outbox = db.collection<OutboxDocument>(CollectionName.outbox);
  }
}
