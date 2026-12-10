import { Injectable } from '@nestjs/common';
import { EventNotFoundError } from '../../../shared/domain/errors';
import type { SeatView } from '../domain/seat-status';
import { EventRepository, SeatInventoryRepository, type EventView } from './ports';

@Injectable()
export class GetEventQuery {
  constructor(
    private readonly events: EventRepository,
    private readonly seats: SeatInventoryRepository,
  ) {}

  async execute(eventId: string): Promise<EventView> {
    const event = await this.events.findById(eventId);
    if (!event) throw new EventNotFoundError(eventId);
    return { event, inventory: await this.seats.inventoryOf(event.id) };
  }
}

@Injectable()
export class GetSeatMapQuery {
  constructor(
    private readonly events: EventRepository,
    private readonly seats: SeatInventoryRepository,
  ) {}

  async execute(eventId: string): Promise<SeatView[]> {
    const event = await this.events.findById(eventId);
    if (!event) throw new EventNotFoundError(eventId);
    return this.seats.seatMapOf(event.id);
  }
}
