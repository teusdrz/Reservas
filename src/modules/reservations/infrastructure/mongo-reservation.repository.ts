import { Injectable } from '@nestjs/common';
import { ObjectId } from 'mongodb';
import { InvariantViolationError, SeatUnavailableError } from '../../../shared/domain/errors';
import type { ReservationDocument } from '../../../shared/infrastructure/mongo/documents';
import { MongoCollections } from '../../../shared/infrastructure/mongo/mongo-collections';
import { toObjectId } from '../../../shared/infrastructure/mongo/object-id';
import { MongoTransactionRunner } from '../../../shared/infrastructure/mongo/transaction-runner';
import { SeatStatus } from '../../events/domain/seat-status';
import { buildOutboxDocument } from '../../outbox/outbox-document';
import { Reservation, ReservationStatus, type Settlement } from '../domain/reservation';
import {
  IdempotencyLeaseLostError,
  type PlaceHoldCommand,
  ReservationRepository,
} from '../application/ports';

@Injectable()
export class MongoReservationRepository extends ReservationRepository {
  constructor(
    private readonly collections: MongoCollections,
    private readonly transactions: MongoTransactionRunner,
  ) {
    super();
  }

  nextId(): string {
    return new ObjectId().toHexString();
  }

  async placeHold(command: PlaceHoldCommand): Promise<{ outboxMessageId: string }> {
    const { reservation, idempotencyKey, ownerToken, message } = command;
    const reservationId = ObjectId.createFromHexString(reservation.id);
    const eventId = ObjectId.createFromHexString(reservation.eventId);
    const seatIds = [...reservation.seatIds];
    // Capturado fora da transação: o contexto de trace é o da requisição HTTP.
    const outboxDocument = buildOutboxDocument({
      type: message.type,
      aggregateId: reservation.id,
      payload: message,
      now: reservation.createdAt,
    });

    await this.transactions.run('reservation.place_hold', async (session) => {
      // 1) Transição condicional AVAILABLE → HELD. Se outro pedido levou qualquer
      //    assento, modifiedCount < N e abortamos TUDO (tudo-ou-nada).
      const hold = await this.collections.seats.updateMany(
        { eventId, seatId: { $in: seatIds }, status: SeatStatus.AVAILABLE },
        { $set: { status: SeatStatus.HELD, reservationId, updatedAt: reservation.createdAt } },
        { session },
      );
      if (hold.modifiedCount !== seatIds.length) {
        const blocking = await this.collections.seats
          .find(
            {
              eventId,
              seatId: { $in: seatIds },
              status: { $ne: SeatStatus.AVAILABLE },
              reservationId: { $ne: reservationId },
            },
            { session, projection: { _id: 0, seatId: 1 } },
          )
          .toArray();
        const blocked = new Set(blocking.map((seat) => seat.seatId));
        throw new SeatUnavailableError(
          blocked.size > 0 ? seatIds.filter((id) => blocked.has(id)) : seatIds,
        );
      }

      // 2) A reserva e 3) o evento a publicar (outbox) entram no MESMO commit.
      await this.collections.reservations.insertOne(
        toDocument(reservation, reservationId, eventId),
        { session },
      );
      await this.collections.outbox.insertOne(outboxDocument, { session });

      // 4) Conclui a idempotência com fencing token: se o lease foi assumido por outra
      //    réplica, este commit é abortado e nada do que foi feito acima persiste.
      const fenced = await this.collections.idempotencyKeys.updateOne(
        { _id: idempotencyKey, ownerToken, state: 'IN_PROGRESS' },
        {
          $set: {
            state: 'COMPLETED',
            outcome: { type: 'RESERVATION', reservationId: reservation.id },
            updatedAt: reservation.createdAt,
          },
        },
        { session },
      );
      if (fenced.matchedCount !== 1) throw new IdempotencyLeaseLostError(idempotencyKey);
    });

    return { outboxMessageId: outboxDocument._id.toHexString() };
  }

  async findById(reservationId: string): Promise<Reservation | null> {
    const _id = toObjectId(reservationId);
    if (!_id) return null;
    const document = await this.collections.reservations.findOne({ _id });
    return document ? toDomain(document) : null;
  }

  async settle(settlement: Settlement): Promise<boolean> {
    const { from, to, seatStatus } = settlement;
    const reservationId = ObjectId.createFromHexString(from.id);
    const eventId = ObjectId.createFromHexString(from.eventId);
    const seatIds = [...from.seatIds];
    const seatUpdate =
      seatStatus === SeatStatus.SOLD
        ? { status: SeatStatus.SOLD, updatedAt: to.updatedAt }
        : { status: SeatStatus.AVAILABLE, reservationId: null, updatedAt: to.updatedAt };

    return this.transactions.run('reservation.settle', async (session) => {
      // Guarda de estado: só liquida quem ainda está PENDING (consumidor idempotente,
      // corrida pagamento × expiração resolvida pelo banco, não por locks em memória).
      const updated = await this.collections.reservations.updateOne(
        { _id: reservationId, status: ReservationStatus.PENDING },
        {
          $set: {
            status: to.status,
            cancellationReason: to.cancellationReason,
            updatedAt: to.updatedAt,
          },
        },
        { session },
      );
      if (updated.matchedCount === 0) return false;

      const seats = await this.collections.seats.updateMany(
        { eventId, seatId: { $in: seatIds }, reservationId, status: SeatStatus.HELD },
        { $set: seatUpdate },
        { session },
      );
      if (seats.modifiedCount !== seatIds.length) {
        throw new InvariantViolationError(
          `Reserva ${from.id} PENDING com ${seats.modifiedCount}/${seatIds.length} assentos HELD`,
        );
      }
      return true;
    });
  }

  async findExpiredPending(now: Date, limit: number): Promise<Reservation[]> {
    const documents = await this.collections.reservations
      .find({ status: ReservationStatus.PENDING, expiresAt: { $lte: now } })
      .sort({ expiresAt: 1 })
      .limit(limit)
      .toArray();
    return documents.map(toDomain);
  }

  async oldestPendingCreatedAt(): Promise<Date | null> {
    const oldest = await this.collections.reservations.findOne(
      { status: ReservationStatus.PENDING },
      { sort: { createdAt: 1 }, projection: { createdAt: 1 } },
    );
    return oldest?.createdAt ?? null;
  }

  countPending(): Promise<number> {
    return this.collections.reservations.countDocuments({ status: ReservationStatus.PENDING });
  }
}

function toDocument(
  reservation: PlaceHoldCommand['reservation'],
  _id: ObjectId,
  eventId: ObjectId,
): ReservationDocument {
  return {
    _id,
    eventId,
    seatIds: [...reservation.seatIds],
    status: reservation.status,
    idempotencyKey: reservation.idempotencyKey,
    cancellationReason: reservation.cancellationReason,
    createdAt: reservation.createdAt,
    updatedAt: reservation.updatedAt,
    expiresAt: reservation.expiresAt,
  };
}

function toDomain(document: ReservationDocument): Reservation {
  return Reservation.restore({
    id: document._id.toHexString(),
    eventId: document.eventId.toHexString(),
    seatIds: document.seatIds,
    status: document.status,
    idempotencyKey: document.idempotencyKey,
    cancellationReason: document.cancellationReason ?? null,
    createdAt: document.createdAt,
    updatedAt: document.updatedAt,
    expiresAt: document.expiresAt,
  });
}
