import { ValidationError } from '../../../shared/domain/errors';
import {
  MAX_ROWS,
  MAX_SEATS_PER_ROW,
  formatSeatId,
  parseSeatId,
  type SeatPosition,
} from './seat-id';

export interface LayoutSeat extends SeatPosition {
  readonly id: string;
}

/** Value object que descreve o mapa físico de um evento (fileiras x assentos). */
export class SeatLayout {
  private constructor(
    readonly rows: number,
    readonly seatsPerRow: number,
  ) {}

  static create(rows: number, seatsPerRow: number): SeatLayout {
    if (!Number.isInteger(rows) || rows < 1 || rows > MAX_ROWS) {
      throw new ValidationError(`rows deve ser um inteiro entre 1 e ${MAX_ROWS}`);
    }
    if (!Number.isInteger(seatsPerRow) || seatsPerRow < 1 || seatsPerRow > MAX_SEATS_PER_ROW) {
      throw new ValidationError(`seatsPerRow deve ser um inteiro entre 1 e ${MAX_SEATS_PER_ROW}`);
    }
    return new SeatLayout(rows, seatsPerRow);
  }

  get capacity(): number {
    return this.rows * this.seatsPerRow;
  }

  contains(seatId: string): boolean {
    const position = parseSeatId(seatId);
    return position !== null && position.row < this.rows && position.number <= this.seatsPerRow;
  }

  /** Assentos em ordem natural de leitura: A1, A2, …, B1, … */
  *seats(): Generator<LayoutSeat> {
    for (let row = 0; row < this.rows; row++) {
      for (let number = 1; number <= this.seatsPerRow; number++) {
        yield { id: formatSeatId({ row, number }), row, number };
      }
    }
  }
}
