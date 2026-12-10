import { ErrorCode } from './error-codes';

/** Erro de regra de negócio, seguro para ser exposto ao cliente. */
export class DomainError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
    this.name = new.target.name;
  }
}

export class ValidationError extends DomainError {
  constructor(message: string) {
    super(ErrorCode.VALIDATION_ERROR, message);
  }
}

export class EventNotFoundError extends DomainError {
  constructor(eventId: string) {
    super(ErrorCode.EVENT_NOT_FOUND, `Evento ${eventId} não encontrado`);
  }
}

export class ReservationNotFoundError extends DomainError {
  constructor(reservationId: string) {
    super(ErrorCode.RESERVATION_NOT_FOUND, `Reserva ${reservationId} não encontrada`);
  }
}

export class SeatUnavailableError extends DomainError {
  constructor(readonly seatIds: readonly string[]) {
    super(
      ErrorCode.SEAT_UNAVAILABLE,
      seatIds.length === 1
        ? `Assento ${seatIds[0]} indisponível`
        : `Assentos ${seatIds.join(', ')} indisponíveis`,
    );
  }
}

export class VersionMismatchError extends DomainError {
  constructor(message = 'A versão informada em If-Match não é a versão atual do recurso') {
    super(ErrorCode.VERSION_MISMATCH, message);
  }
}

export class PreconditionRequiredError extends DomainError {
  constructor(message: string) {
    super(ErrorCode.PRECONDITION_REQUIRED, message);
  }
}

export class IdempotencyKeyInProgressError extends DomainError {
  constructor() {
    super(
      ErrorCode.IDEMPOTENCY_KEY_IN_PROGRESS,
      'Uma requisição com esta Idempotency-Key ainda está em processamento; tente novamente em instantes',
    );
  }
}

export class IdempotencyKeyReusedError extends DomainError {
  constructor() {
    super(
      ErrorCode.IDEMPOTENCY_KEY_REUSED,
      'Esta Idempotency-Key já foi usada com um corpo de requisição diferente',
    );
  }
}

/**
 * Violação de invariante interna: nunca deveria acontecer. Não é exposta ao
 * cliente (vira 500) e deve gerar alerta.
 */
export class InvariantViolationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvariantViolationError';
  }
}
