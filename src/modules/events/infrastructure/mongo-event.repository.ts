import { Injectable } from '@nestjs/common';
import { ObjectId } from 'mongodb';
import type { EventDocument, SeatDocument } from '../../../shared/infrastructure/mongo/documents';
import { MongoCollections } from '../../../shared/infrastructure/mongo/mongo-collections';
import { toObjectId } from '../../../shared/infrastructure/mongo/object-id';
import { MongoTransactionRunner } from '../../../shared/infrastructure/mongo/transaction-runner';
import type { EventChanges, EventSnapshot } from '../domain/event';
import { SeatStatus } from '../domain/seat-status';
import { EventRepository, type NewEvent } from '../application/ports';

@Injectable()
export class MongoEventRepository extends EventRepository {
  constructor(
    private readonly collections: MongoCollections,
    private readonly transactions: MongoTransactionRunner,
  ) {
    super();
  }

  async create(input: NewEvent): Promise<EventSnapshot> {
    const event: EventDocument = {
      _id: new ObjectId(),
      name: input.name,
      startsAt: input.startsAt,
      rows: input.layout.rows,
      seatsPerRow: input.layout.seatsPerRow,
      version: 1,
      createdAt: input.now,
      updatedAt: input.now,
    };
    const seats: SeatDocument[] = [...input.layout.seats()].map((seat) => ({
      eventId: event._id,
      seatId: seat.id,
      row: seat.row,
      number: seat.number,
      status: SeatStatus.AVAILABLE,
      reservationId: null,
      updatedAt: input.now,
    }));

    // Evento e assentos nascem juntos: nunca existe evento "sem mapa".
    await this.transactions.run('event.create', async (session) => {
      await this.collections.events.insertOne(event, { session });
      await this.collections.seats.insertMany(seats, { session, ordered: true });
    });
    return toSnapshot(event);
  }

  async findById(eventId: string): Promise<EventSnapshot | null> {
    const _id = toObjectId(eventId);
    if (!_id) return null;
    const document = await this.collections.events.findOne({ _id });
    return document ? toSnapshot(document) : null;
  }

  async updateIfVersion(
    eventId: string,
    expectedVersion: number,
    changes: EventChanges,
    now: Date,
  ): Promise<EventSnapshot | null> {
    const _id = toObjectId(eventId);
    if (!_id) return null;
    // CAS atômico de documento único: o filtro pela versão é o "lock" otimista.
    const document = await this.collections.events.findOneAndUpdate(
      { _id, version: expectedVersion },
      { $set: { ...changes, updatedAt: now }, $inc: { version: 1 } },
      { returnDocument: 'after' },
    );
    return document ? toSnapshot(document) : null;
  }
}

function toSnapshot(document: EventDocument): EventSnapshot {
  return {
    id: document._id.toHexString(),
    name: document.name,
    startsAt: document.startsAt,
    rows: document.rows,
    seatsPerRow: document.seatsPerRow,
    version: document.version,
    createdAt: document.createdAt,
    updatedAt: document.updatedAt,
  };
}
