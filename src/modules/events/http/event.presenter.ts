import type { EventView } from '../application/ports';
import { formatInstant } from '../domain/event';
import type { SeatInventory, SeatView } from '../domain/seat-status';

export interface EventResponse {
  readonly id: string;
  readonly name: string;
  readonly startsAt: string;
  readonly version: number;
  readonly seats: SeatInventory;
}

export function presentEvent({ event, inventory }: EventView): EventResponse {
  return {
    id: event.id,
    name: event.name,
    startsAt: formatInstant(event.startsAt),
    version: event.version,
    seats: {
      total: inventory.total,
      available: inventory.available,
      held: inventory.held,
      sold: inventory.sold,
    },
  };
}

export function presentSeat(seat: SeatView): SeatView {
  return { id: seat.id, status: seat.status, reservationId: seat.reservationId };
}
