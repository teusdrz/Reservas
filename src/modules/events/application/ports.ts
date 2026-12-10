import type { EventChanges, EventSnapshot } from '../domain/event';
import type { SeatLayout } from '../domain/seat-layout';
import type { SeatInventory, SeatView } from '../domain/seat-status';

export interface NewEvent {
  readonly name: string;
  readonly startsAt: Date;
  readonly layout: SeatLayout;
  readonly now: Date;
}

export abstract class EventRepository {
  /** Cria o evento e todos os seus assentos de forma atômica. */
  abstract create(event: NewEvent): Promise<EventSnapshot>;
  abstract findById(eventId: string): Promise<EventSnapshot | null>;
  /**
   * Compare-and-set pela versão: aplica as mudanças somente se a versão atual for
   * `expectedVersion`. Retorna null quando não aplicou (versão divergente ou inexistente).
   */
  abstract updateIfVersion(
    eventId: string,
    expectedVersion: number,
    changes: EventChanges,
    now: Date,
  ): Promise<EventSnapshot | null>;
}

export abstract class SeatInventoryRepository {
  abstract inventoryOf(eventId: string): Promise<SeatInventory>;
  abstract seatMapOf(eventId: string): Promise<SeatView[]>;
  /** Leitura barata (fora de transação) para falhar rápido sob contenção. */
  abstract findUnavailable(eventId: string, seatIds: readonly string[]): Promise<string[]>;
}

export interface EventView {
  readonly event: EventSnapshot;
  readonly inventory: SeatInventory;
}
