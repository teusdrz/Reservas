import { Injectable } from '@nestjs/common';
import { Clock } from '../../../shared/domain/clock';
import { normalizeEventName, parseInstant } from '../domain/event';
import { SeatLayout } from '../domain/seat-layout';
import { EventRepository, type EventView } from './ports';

export interface CreateEventCommand {
  readonly name: string;
  readonly startsAt: string;
  readonly rows: number;
  readonly seatsPerRow: number;
}

@Injectable()
export class CreateEventUseCase {
  constructor(
    private readonly events: EventRepository,
    private readonly clock: Clock,
  ) {}

  async execute(command: CreateEventCommand): Promise<EventView> {
    const layout = SeatLayout.create(command.rows, command.seatsPerRow);
    const event = await this.events.create({
      name: normalizeEventName(command.name),
      startsAt: parseInstant(command.startsAt),
      layout,
      now: this.clock.now(),
    });
    // Evento recém-criado: inventário conhecido sem round-trip extra ao banco.
    const capacity = layout.capacity;
    return { event, inventory: { total: capacity, available: capacity, held: 0, sold: 0 } };
  }
}
