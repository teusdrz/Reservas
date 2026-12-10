import type { IdempotencyRecord, StoredOutcome } from '../domain/idempotency';
import type { Reservation, ReservationSnapshot, Settlement } from '../domain/reservation';
import type { ReservationCreatedV1 } from '../domain/reservation-created.event';

/** O registro de idempotência mudou de dono (lease expirou e outra réplica assumiu). */
export class IdempotencyLeaseLostError extends Error {
  constructor(key: string) {
    super(`Posse da Idempotency-Key "${key}" foi perdida para outra réplica`);
    this.name = 'IdempotencyLeaseLostError';
  }
}

export interface PlaceHoldCommand {
  readonly reservation: ReservationSnapshot;
  readonly idempotencyKey: string;
  readonly ownerToken: string;
  readonly message: ReservationCreatedV1;
}

export abstract class ReservationRepository {
  abstract nextId(): string;
  /**
   * Em UMA transação: segura (HELD) todos os assentos ou nenhum, grava a reserva,
   * grava a mensagem na outbox e conclui o registro de idempotência (com fencing).
   * @throws SeatUnavailableError quando algum assento não está disponível
   * @throws IdempotencyLeaseLostError quando outra réplica assumiu a chave
   */
  abstract placeHold(command: PlaceHoldCommand): Promise<{ outboxMessageId: string }>;
  abstract findById(reservationId: string): Promise<Reservation | null>;
  /**
   * Aplica a liquidação (CONFIRMED/CANCELLED) com guarda `status = PENDING` e ajusta os
   * assentos na mesma transação. Retorna false se outra réplica já liquidou (idempotente).
   */
  abstract settle(settlement: Settlement): Promise<boolean>;
  abstract findExpiredPending(now: Date, limit: number): Promise<Reservation[]>;
  abstract oldestPendingCreatedAt(): Promise<Date | null>;
}

export type AcquireResult =
  | { readonly acquired: true }
  | { readonly acquired: false; readonly existing: IdempotencyRecord | null };

export abstract class IdempotencyStore {
  abstract tryAcquire(input: {
    key: string;
    fingerprint: string;
    ownerToken: string;
    leaseExpiresAt: Date;
    now: Date;
  }): Promise<AcquireResult>;
  /** Compare-and-set no token do dono anterior: só uma réplica consegue assumir. */
  abstract takeOver(
    key: string,
    previousOwnerToken: string,
    newOwnerToken: string,
    leaseExpiresAt: Date,
  ): Promise<boolean>;
  abstract complete(
    key: string,
    ownerToken: string,
    outcome: StoredOutcome,
    now: Date,
  ): Promise<boolean>;
  /** Libera a chave após falha de infraestrutura, permitindo nova tentativa do cliente. */
  abstract release(key: string, ownerToken: string): Promise<void>;
}

/** Dica de despacho imediato da outbox (caminho rápido); a garantia vem do relay. */
export abstract class OutboxDispatcher {
  abstract dispatchSoon(messageId: string): void;
}
