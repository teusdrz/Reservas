/**
 * Adaptadores em memória que respeitam o contrato das portas. Em Node, um trecho sem
 * `await` é atômico, então check-and-set aqui é equivalente às operações condicionais
 * do MongoDB. Usados nos testes de caso de uso e de contrato HTTP (sem Docker).
 */
import { randomBytes } from 'node:crypto';
import { SeatUnavailableError } from '../../src/shared/domain/errors';
import {
  EventRepository,
  type NewEvent,
  SeatInventoryRepository,
} from '../../src/modules/events/application/ports';
import type { EventChanges, EventSnapshot } from '../../src/modules/events/domain/event';
import {
  type SeatInventory,
  SeatStatus,
  type SeatView,
} from '../../src/modules/events/domain/seat-status';
import {
  type AcquireResult,
  IdempotencyLeaseLostError,
  IdempotencyStore,
  OutboxDispatcher,
  type PlaceHoldCommand,
  ReservationRepository,
} from '../../src/modules/reservations/application/ports';
import type {
  IdempotencyRecord,
  StoredOutcome,
} from '../../src/modules/reservations/domain/idempotency';
import {
  Reservation,
  ReservationStatus,
  type ReservationSnapshot,
  type Settlement,
} from '../../src/modules/reservations/domain/reservation';
import type { ReservationCreatedV1 } from '../../src/modules/reservations/domain/reservation-created.event';

export const newId = (): string => randomBytes(12).toString('hex');

interface SeatRecord {
  seatId: string;
  row: number;
  number: number;
  status: SeatStatus;
  reservationId: string | null;
}

export class InMemoryDatabase {
  readonly events = new Map<string, EventSnapshot>();
  readonly seats = new Map<string, SeatRecord[]>();
  readonly reservations = new Map<string, ReservationSnapshot>();
  readonly idempotency = new Map<string, IdempotencyRecord>();
  readonly outbox: { id: string; message: ReservationCreatedV1 }[] = [];

  seatsOf(eventId: string): SeatRecord[] {
    return this.seats.get(eventId) ?? [];
  }
}

export class InMemoryEventRepository extends EventRepository {
  constructor(private readonly db: InMemoryDatabase) {
    super();
  }

  create(input: NewEvent): Promise<EventSnapshot> {
    const event: EventSnapshot = {
      id: newId(),
      name: input.name,
      startsAt: input.startsAt,
      rows: input.layout.rows,
      seatsPerRow: input.layout.seatsPerRow,
      version: 1,
      createdAt: input.now,
      updatedAt: input.now,
    };
    this.db.events.set(event.id, event);
    this.db.seats.set(
      event.id,
      [...input.layout.seats()].map((seat) => ({
        seatId: seat.id,
        row: seat.row,
        number: seat.number,
        status: SeatStatus.AVAILABLE,
        reservationId: null,
      })),
    );
    return Promise.resolve(event);
  }

  findById(eventId: string): Promise<EventSnapshot | null> {
    return Promise.resolve(this.db.events.get(eventId) ?? null);
  }

  updateIfVersion(
    eventId: string,
    expectedVersion: number,
    changes: EventChanges,
    now: Date,
  ): Promise<EventSnapshot | null> {
    const current = this.db.events.get(eventId);
    if (!current || current.version !== expectedVersion) return Promise.resolve(null);
    const updated: EventSnapshot = {
      ...current,
      ...changes,
      version: current.version + 1,
      updatedAt: now,
    };
    this.db.events.set(eventId, updated);
    return Promise.resolve(updated);
  }
}

export class InMemorySeatInventoryRepository extends SeatInventoryRepository {
  constructor(private readonly db: InMemoryDatabase) {
    super();
  }

  inventoryOf(eventId: string): Promise<SeatInventory> {
    const seats = this.db.seatsOf(eventId);
    const count = (status: SeatStatus) => seats.filter((seat) => seat.status === status).length;
    return Promise.resolve({
      total: seats.length,
      available: count(SeatStatus.AVAILABLE),
      held: count(SeatStatus.HELD),
      sold: count(SeatStatus.SOLD),
    });
  }

  seatMapOf(eventId: string): Promise<SeatView[]> {
    return Promise.resolve(
      this.db.seatsOf(eventId).map((seat) => ({
        id: seat.seatId,
        status: seat.status,
        reservationId: seat.reservationId,
      })),
    );
  }

  findUnavailable(eventId: string, seatIds: readonly string[]): Promise<string[]> {
    const seats = this.db.seatsOf(eventId);
    return Promise.resolve(
      seatIds.filter(
        (id) => seats.find((seat) => seat.seatId === id)?.status !== SeatStatus.AVAILABLE,
      ),
    );
  }
}

export class InMemoryReservationRepository extends ReservationRepository {
  constructor(private readonly db: InMemoryDatabase) {
    super();
  }

  nextId(): string {
    return newId();
  }

  placeHold(command: PlaceHoldCommand): Promise<{ outboxMessageId: string }> {
    const { reservation, idempotencyKey, ownerToken, message } = command;
    const seats = this.db.seatsOf(reservation.eventId);
    const wanted = reservation.seatIds.map((id) => seats.find((seat) => seat.seatId === id));
    const blocked = reservation.seatIds.filter(
      (_, index) => wanted[index]?.status !== SeatStatus.AVAILABLE,
    );
    if (blocked.length > 0) return Promise.reject(new SeatUnavailableError(blocked));

    const record = this.db.idempotency.get(idempotencyKey);
    if (!record || record.ownerToken !== ownerToken || record.state !== 'IN_PROGRESS') {
      return Promise.reject(new IdempotencyLeaseLostError(idempotencyKey));
    }
    for (const seat of wanted) {
      if (seat) {
        seat.status = SeatStatus.HELD;
        seat.reservationId = reservation.id;
      }
    }
    this.db.reservations.set(reservation.id, reservation);
    this.db.idempotency.set(idempotencyKey, {
      ...record,
      state: 'COMPLETED',
      outcome: { type: 'RESERVATION', reservationId: reservation.id },
    });
    const outboxMessageId = newId();
    this.db.outbox.push({ id: outboxMessageId, message });
    return Promise.resolve({ outboxMessageId });
  }

  findById(reservationId: string): Promise<Reservation | null> {
    const snapshot = this.db.reservations.get(reservationId);
    return Promise.resolve(snapshot ? Reservation.restore(snapshot) : null);
  }

  settle(settlement: Settlement): Promise<boolean> {
    const current = this.db.reservations.get(settlement.from.id);
    if (!current || current.status !== ReservationStatus.PENDING) return Promise.resolve(false);
    this.db.reservations.set(current.id, settlement.to);
    for (const seat of this.db.seatsOf(current.eventId)) {
      if (seat.reservationId === current.id && seat.status === SeatStatus.HELD) {
        seat.status = settlement.seatStatus;
        if (settlement.seatStatus === SeatStatus.AVAILABLE) seat.reservationId = null;
      }
    }
    return Promise.resolve(true);
  }

  findExpiredPending(now: Date, limit: number): Promise<Reservation[]> {
    return Promise.resolve(
      [...this.db.reservations.values()]
        .filter(
          (r) => r.status === ReservationStatus.PENDING && r.expiresAt.getTime() <= now.getTime(),
        )
        .slice(0, limit)
        .map((snapshot) => Reservation.restore(snapshot)),
    );
  }

  oldestPendingCreatedAt(): Promise<Date | null> {
    const pending = [...this.db.reservations.values()].filter(
      (r) => r.status === ReservationStatus.PENDING,
    );
    pending.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    return Promise.resolve(pending[0]?.createdAt ?? null);
  }
}

export class InMemoryIdempotencyStore extends IdempotencyStore {
  constructor(private readonly db: InMemoryDatabase) {
    super();
  }

  tryAcquire(input: {
    key: string;
    fingerprint: string;
    ownerToken: string;
    leaseExpiresAt: Date;
  }): Promise<AcquireResult> {
    const existing = this.db.idempotency.get(input.key);
    if (existing) return Promise.resolve({ acquired: false, existing });
    this.db.idempotency.set(input.key, {
      key: input.key,
      fingerprint: input.fingerprint,
      state: 'IN_PROGRESS',
      ownerToken: input.ownerToken,
      leaseExpiresAt: input.leaseExpiresAt,
      outcome: null,
    });
    return Promise.resolve({ acquired: true });
  }

  takeOver(
    key: string,
    previousOwnerToken: string,
    newOwnerToken: string,
    leaseExpiresAt: Date,
  ): Promise<boolean> {
    const record = this.db.idempotency.get(key);
    if (!record || record.ownerToken !== previousOwnerToken || record.state !== 'IN_PROGRESS') {
      return Promise.resolve(false);
    }
    this.db.idempotency.set(key, { ...record, ownerToken: newOwnerToken, leaseExpiresAt });
    return Promise.resolve(true);
  }

  complete(key: string, ownerToken: string, outcome: StoredOutcome): Promise<boolean> {
    const record = this.db.idempotency.get(key);
    if (!record || record.ownerToken !== ownerToken || record.state !== 'IN_PROGRESS') {
      return Promise.resolve(false);
    }
    this.db.idempotency.set(key, { ...record, state: 'COMPLETED', outcome });
    return Promise.resolve(true);
  }

  release(key: string, ownerToken: string): Promise<void> {
    const record = this.db.idempotency.get(key);
    if (record?.ownerToken === ownerToken && record.state === 'IN_PROGRESS')
      this.db.idempotency.delete(key);
    return Promise.resolve();
  }
}

export class RecordingOutboxDispatcher extends OutboxDispatcher {
  readonly dispatched: string[] = [];

  dispatchSoon(messageId: string): void {
    this.dispatched.push(messageId);
  }
}
