import { Injectable } from '@nestjs/common';
import { Clock } from '../../../shared/domain/clock';
import { EventNotFoundError, VersionMismatchError } from '../../../shared/domain/errors';
import { buildEventChanges } from '../domain/event';
import { parseIfMatch } from '../domain/etag';
import { EventRepository, SeatInventoryRepository, type EventView } from './ports';

export interface UpdateEventCommand {
  readonly eventId: string;
  readonly ifMatch: string | undefined;
  readonly name?: string;
  readonly startsAt?: string;
}

/**
 * Edição com controle de concorrência otimista (If-Match/ETag).
 * Duas edições concorrentes a partir da mesma versão: exatamente uma vence,
 * a outra recebe 412 — nunca há sobrescrita silenciosa.
 */
@Injectable()
export class UpdateEventUseCase {
  constructor(
    private readonly events: EventRepository,
    private readonly seats: SeatInventoryRepository,
    private readonly clock: Clock,
  ) {}

  async execute(command: UpdateEventCommand): Promise<EventView> {
    const expectedVersion = parseIfMatch(command.ifMatch);
    const changes = buildEventChanges({
      ...(command.name !== undefined && { name: command.name }),
      ...(command.startsAt !== undefined && { startsAt: command.startsAt }),
    });

    const updated =
      expectedVersion === undefined
        ? null
        : await this.events.updateIfVersion(
            command.eventId,
            expectedVersion,
            changes,
            this.clock.now(),
          );

    if (!updated) {
      // Diferencia 404 de 412 apenas no caminho de falha (o caminho feliz é 1 round-trip).
      const current = await this.events.findById(command.eventId);
      if (!current) throw new EventNotFoundError(command.eventId);
      throw new VersionMismatchError(
        `A versão atual do evento é ${current.version}; recarregue o recurso e tente novamente`,
      );
    }
    return { event: updated, inventory: await this.seats.inventoryOf(updated.id) };
  }
}
