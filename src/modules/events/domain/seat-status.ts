export const SeatStatus = {
  AVAILABLE: 'AVAILABLE',
  HELD: 'HELD',
  SOLD: 'SOLD',
} as const;

export type SeatStatus = (typeof SeatStatus)[keyof typeof SeatStatus];

export interface SeatInventory {
  readonly total: number;
  readonly available: number;
  readonly held: number;
  readonly sold: number;
}

export interface SeatView {
  readonly id: string;
  readonly status: SeatStatus;
  readonly reservationId: string | null;
}
