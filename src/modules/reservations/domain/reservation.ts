import { InvariantViolationError } from '../../../shared/domain/errors';
import { SeatStatus } from '../../events/domain/seat-status';

export const ReservationStatus = {
  PENDING: 'PENDING',
  CONFIRMED: 'CONFIRMED',
  CANCELLED: 'CANCELLED',
} as const;
export type ReservationStatus = (typeof ReservationStatus)[keyof typeof ReservationStatus];
export type FinalReservationStatus = Exclude<ReservationStatus, 'PENDING'>;

export const CancellationReason = {
  PAYMENT_DECLINED: 'PAYMENT_DECLINED',
  HOLD_EXPIRED: 'HOLD_EXPIRED',
} as const;
export type CancellationReason = (typeof CancellationReason)[keyof typeof CancellationReason];

/** Máquina de estados: PENDING é o único estado não terminal. */
const ALLOWED_TRANSITIONS: Readonly<Record<ReservationStatus, readonly ReservationStatus[]>> = {
  PENDING: [ReservationStatus.CONFIRMED, ReservationStatus.CANCELLED],
  CONFIRMED: [],
  CANCELLED: [],
};

/** Estado dos assentos implicado pelo estado da reserva. */
const SEAT_STATUS_BY_RESERVATION: Readonly<Record<ReservationStatus, SeatStatus>> = {
  PENDING: SeatStatus.HELD,
  CONFIRMED: SeatStatus.SOLD,
  CANCELLED: SeatStatus.AVAILABLE,
};

export interface ReservationSnapshot {
  readonly id: string;
  readonly eventId: string;
  readonly seatIds: readonly string[];
  readonly status: ReservationStatus;
  readonly idempotencyKey: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly expiresAt: Date;
  readonly cancellationReason: CancellationReason | null;
}

export interface Settlement {
  readonly from: ReservationSnapshot;
  readonly to: ReservationSnapshot;
  readonly seatStatus: SeatStatus;
}

export class Reservation {
  private constructor(private readonly state: ReservationSnapshot) {}

  static place(input: {
    id: string;
    eventId: string;
    seatIds: readonly string[];
    idempotencyKey: string;
    now: Date;
    holdTtlSeconds: number;
  }): Reservation {
    return new Reservation({
      id: input.id,
      eventId: input.eventId,
      seatIds: [...input.seatIds],
      status: ReservationStatus.PENDING,
      idempotencyKey: input.idempotencyKey,
      createdAt: input.now,
      updatedAt: input.now,
      expiresAt: new Date(input.now.getTime() + input.holdTtlSeconds * 1_000),
      cancellationReason: null,
    });
  }

  static restore(snapshot: ReservationSnapshot): Reservation {
    return new Reservation(snapshot);
  }

  get id(): string {
    return this.state.id;
  }
  get eventId(): string {
    return this.state.eventId;
  }
  get seatIds(): readonly string[] {
    return this.state.seatIds;
  }
  get status(): ReservationStatus {
    return this.state.status;
  }
  get createdAt(): Date {
    return this.state.createdAt;
  }

  isPending(): boolean {
    return this.state.status === ReservationStatus.PENDING;
  }

  isExpired(now: Date): boolean {
    return this.isPending() && this.state.expiresAt.getTime() <= now.getTime();
  }

  /** Planeja a transição para um estado final; quem persiste aplica com guarda (status = PENDING). */
  settle(
    target: FinalReservationStatus,
    now: Date,
    reason: CancellationReason | null = null,
  ): Settlement {
    if (!ALLOWED_TRANSITIONS[this.state.status].includes(target)) {
      throw new InvariantViolationError(
        `Transição inválida da reserva ${this.state.id}: ${this.state.status} → ${target}`,
      );
    }
    if (target === ReservationStatus.CANCELLED && reason === null) {
      throw new InvariantViolationError('Cancelamento exige um motivo');
    }
    return {
      from: this.state,
      to: {
        ...this.state,
        status: target,
        updatedAt: now,
        cancellationReason: target === ReservationStatus.CANCELLED ? reason : null,
      },
      seatStatus: SEAT_STATUS_BY_RESERVATION[target],
    };
  }

  toSnapshot(): ReservationSnapshot {
    return this.state;
  }
}

export function seatStatusFor(status: ReservationStatus): SeatStatus {
  return SEAT_STATUS_BY_RESERVATION[status];
}
