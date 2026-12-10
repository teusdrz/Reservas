import { Injectable } from '@nestjs/common';
import { MongoCollections } from '../../../shared/infrastructure/mongo/mongo-collections';
import { toObjectId } from '../../../shared/infrastructure/mongo/object-id';
import { SeatInventoryRepository } from '../application/ports';
import { type SeatInventory, SeatStatus, type SeatView } from '../domain/seat-status';

@Injectable()
export class MongoSeatInventoryRepository extends SeatInventoryRepository {
  constructor(private readonly collections: MongoCollections) {
    super();
  }

  async inventoryOf(eventId: string): Promise<SeatInventory> {
    const _id = toObjectId(eventId);
    const counts = { [SeatStatus.AVAILABLE]: 0, [SeatStatus.HELD]: 0, [SeatStatus.SOLD]: 0 };
    if (!_id) return { total: 0, available: 0, held: 0, sold: 0 };

    const groups = await this.collections.seats
      .aggregate<{ _id: SeatStatus; count: number }>([
        { $match: { eventId: _id } },
        { $group: { _id: '$status', count: { $sum: 1 } } },
      ])
      .toArray();
    for (const group of groups) counts[group._id] = group.count;

    const available = counts[SeatStatus.AVAILABLE];
    const held = counts[SeatStatus.HELD];
    const sold = counts[SeatStatus.SOLD];
    return { total: available + held + sold, available, held, sold };
  }

  async seatMapOf(eventId: string): Promise<SeatView[]> {
    const _id = toObjectId(eventId);
    if (!_id) return [];
    const seats = await this.collections.seats
      .find({ eventId: _id }, { projection: { _id: 0, seatId: 1, status: 1, reservationId: 1 } })
      .sort({ row: 1, number: 1 })
      .toArray();
    return seats.map((seat) => ({
      id: seat.seatId,
      status: seat.status,
      reservationId: seat.reservationId ? seat.reservationId.toHexString() : null,
    }));
  }

  async findUnavailable(eventId: string, seatIds: readonly string[]): Promise<string[]> {
    const _id = toObjectId(eventId);
    if (!_id) return [...seatIds];
    const blocked = await this.collections.seats
      .find(
        { eventId: _id, seatId: { $in: [...seatIds] }, status: { $ne: SeatStatus.AVAILABLE } },
        { projection: { _id: 0, seatId: 1 } },
      )
      .toArray();
    return sortLike(
      seatIds,
      blocked.map((seat) => seat.seatId),
    );
  }
}

/** Mantém a ordem da requisição na mensagem de erro (determinismo). */
function sortLike(reference: readonly string[], values: string[]): string[] {
  const wanted = new Set(values);
  return reference.filter((value) => wanted.has(value));
}
