import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../../../config/app-config';
import { fullJitterBackoff, sleep } from '../../../shared/application/backoff';
import { BusinessTelemetry } from '../../../shared/application/business-telemetry';
import { Clock } from '../../../shared/domain/clock';
import {
  DomainError,
  EventNotFoundError,
  IdempotencyKeyInProgressError,
  IdempotencyKeyReusedError,
  InvariantViolationError,
  SeatUnavailableError,
} from '../../../shared/domain/errors';
import { EventRepository, SeatInventoryRepository } from '../../events/application/ports';
import { SeatLayout } from '../../events/domain/seat-layout';
import {
  decideOnExistingKey,
  parseIdempotencyKey,
  requestFingerprint,
  type StoredOutcome,
} from '../domain/idempotency';
import { Reservation } from '../domain/reservation';
import { reservationCreatedV1 } from '../domain/reservation-created.event';
import { validateSeatSelection } from '../domain/seat-selection';
import {
  IdempotencyLeaseLostError,
  IdempotencyStore,
  OutboxDispatcher,
  ReservationRepository,
} from './ports';

export interface CreateReservationCommand {
  readonly eventId: string;
  readonly seatIds: readonly string[];
  readonly idempotencyKey: string | undefined;
}

type Ownership =
  { readonly type: 'OWNED' } | { readonly type: 'REPLAY'; readonly outcome: StoredOutcome };

const WAIT_BACKOFF = { baseMs: 25, maxMs: 250 } as const;

/**
 * Caso de uso central. Garantias (válidas com N réplicas, sem estado em memória):
 * 1. Nenhum assento em duas reservas: transição AVAILABLE→HELD condicional, em transação.
 * 2. Tudo-ou-nada: se qualquer assento falhar, a transação inteira é abortada.
 * 3. Idempotência: registro único por chave no MongoDB, com lease + fencing token.
 * 5. Evento publicado mesmo com queda: outbox gravada na mesma transação.
 */
@Injectable()
export class CreateReservationUseCase {
  private readonly logger = new Logger(CreateReservationUseCase.name);

  constructor(
    private readonly events: EventRepository,
    private readonly seats: SeatInventoryRepository,
    private readonly reservations: ReservationRepository,
    private readonly idempotency: IdempotencyStore,
    private readonly outbox: OutboxDispatcher,
    private readonly telemetry: BusinessTelemetry,
    private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async execute(command: CreateReservationCommand): Promise<Reservation> {
    const key = parseIdempotencyKey(command.idempotencyKey);
    const event = await this.events.findById(command.eventId);
    if (!event) throw new EventNotFoundError(command.eventId);

    const layout = SeatLayout.create(event.rows, event.seatsPerRow);
    const seatIds = validateSeatSelection(command.seatIds, layout);
    const fingerprint = requestFingerprint(event.id, seatIds);
    const ownerToken = randomUUID();

    const ownership = await this.acquireOwnership(key, fingerprint, ownerToken);
    if (ownership.type === 'REPLAY') return this.replay(ownership.outcome);

    return this.placeReservation({ key, ownerToken, eventId: event.id, seatIds });
  }

  private async acquireOwnership(
    key: string,
    fingerprint: string,
    ownerToken: string,
  ): Promise<Ownership> {
    const { waitTimeoutMs, leaseMs } = this.config.idempotency;
    // Prazo em relógio monotônico: imune a ajustes do relógio de parede.
    const deadline = performance.now() + waitTimeoutMs;
    let waited = false;

    for (let attempt = 1; ; attempt++) {
      const now = this.clock.now();
      const leaseExpiresAt = new Date(now.getTime() + leaseMs);
      const result = await this.idempotency.tryAcquire({
        key,
        fingerprint,
        ownerToken,
        leaseExpiresAt,
        now,
      });
      if (result.acquired) {
        if (waited) this.telemetry.idempotency('waited');
        return { type: 'OWNED' };
      }
      // Registro sumiu entre o insert e a leitura (liberado por falha): tenta de novo.
      if (!result.existing) continue;

      const decision = decideOnExistingKey(result.existing, fingerprint, now);
      switch (decision.kind) {
        case 'MISMATCH':
          this.telemetry.idempotency('mismatch');
          throw new IdempotencyKeyReusedError();
        case 'REPLAY':
          this.telemetry.idempotency('replayed');
          return { type: 'REPLAY', outcome: decision.outcome };
        case 'TAKE_OVER':
          if (
            await this.idempotency.takeOver(
              key,
              result.existing.ownerToken,
              ownerToken,
              leaseExpiresAt,
            )
          ) {
            this.telemetry.idempotency('lease_taken_over');
            this.logger.warn({
              msg: 'idempotency lease expired; ownership taken over',
              idempotencyKey: key,
            });
            return { type: 'OWNED' };
          }
          continue;
        case 'WAIT':
          if (performance.now() >= deadline) {
            this.telemetry.idempotency('in_progress_timeout');
            throw new IdempotencyKeyInProgressError();
          }
          waited = true;
          await sleep(Math.max(5, fullJitterBackoff(attempt, WAIT_BACKOFF)));
          continue;
      }
    }
  }

  private async placeReservation(input: {
    key: string;
    ownerToken: string;
    eventId: string;
    seatIds: readonly string[];
  }): Promise<Reservation> {
    const { key, ownerToken, eventId, seatIds } = input;

    // Fail-fast fora da transação: sob disputa intensa, a maioria dos perdedores
    // é rejeitada aqui sem abrir transação (evita tempestade de write conflicts).
    const unavailable = await this.seats.findUnavailable(eventId, seatIds);
    if (unavailable.length > 0) {
      return this.rejectAndRemember(new SeatUnavailableError(unavailable), key, ownerToken);
    }

    const reservation = Reservation.place({
      id: this.reservations.nextId(),
      eventId,
      seatIds,
      idempotencyKey: key,
      now: this.clock.now(),
      holdTtlSeconds: this.config.reservation.holdTtlSeconds,
    });
    const snapshot = reservation.toSnapshot();

    try {
      const { outboxMessageId } = await this.reservations.placeHold({
        reservation: snapshot,
        idempotencyKey: key,
        ownerToken,
        message: reservationCreatedV1(snapshot),
      });
      this.telemetry.reservationCreated();
      this.outbox.dispatchSoon(outboxMessageId);
      return reservation;
    } catch (error) {
      if (error instanceof SeatUnavailableError)
        return this.rejectAndRemember(error, key, ownerToken);
      if (error instanceof IdempotencyLeaseLostError) throw new IdempotencyKeyInProgressError();
      // Falha de infraestrutura: nada foi gravado (transação abortada). Libera a chave
      // para que o reenvio do cliente possa ser processado do zero.
      await this.idempotency.release(key, ownerToken).catch((releaseError: unknown) =>
        this.logger.error({
          msg: 'failed to release idempotency key',
          idempotencyKey: key,
          err: releaseError,
        }),
      );
      throw error;
    }
  }

  /** Erros de negócio também são resultado idempotente: o reenvio recebe o mesmo 409. */
  private async rejectAndRemember(
    error: DomainError,
    key: string,
    ownerToken: string,
  ): Promise<never> {
    await this.idempotency.complete(
      key,
      ownerToken,
      { type: 'ERROR', code: error.code, message: error.message },
      this.clock.now(),
    );
    throw error;
  }

  private async replay(outcome: StoredOutcome): Promise<Reservation> {
    if (outcome.type === 'ERROR') throw new DomainError(outcome.code, outcome.message);
    const reservation = await this.reservations.findById(outcome.reservationId);
    if (!reservation) {
      throw new InvariantViolationError(
        `Registro de idempotência aponta para reserva inexistente ${outcome.reservationId}`,
      );
    }
    return reservation;
  }
}
