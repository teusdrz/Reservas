/**
 * Identificador de assento: letra da fileira (A..Z) + número a partir de 1 (ex.: "B7").
 */
export const MAX_ROWS = 26;
export const MAX_SEATS_PER_ROW = 100;

const SEAT_ID_PATTERN = /^([A-Z])([1-9]\d{0,2})$/;
const FIRST_ROW_CHAR_CODE = 'A'.charCodeAt(0);

export interface SeatPosition {
  /** Índice da fileira, base 0 (A = 0). */
  readonly row: number;
  /** Número do assento na fileira, base 1. */
  readonly number: number;
}

export function rowLabel(rowIndex: number): string {
  if (!Number.isInteger(rowIndex) || rowIndex < 0 || rowIndex >= MAX_ROWS) {
    throw new RangeError(`Índice de fileira inválido: ${rowIndex}`);
  }
  return String.fromCharCode(FIRST_ROW_CHAR_CODE + rowIndex);
}

export function formatSeatId(position: SeatPosition): string {
  return `${rowLabel(position.row)}${position.number}`;
}

/** Retorna null para formatos inválidos (sem lançar): validação é decisão do chamador. */
export function parseSeatId(raw: string): SeatPosition | null {
  const match = SEAT_ID_PATTERN.exec(raw);
  if (!match) return null;
  const [, rowChar, numberText] = match;
  if (rowChar === undefined || numberText === undefined) return null;
  return { row: rowChar.charCodeAt(0) - FIRST_ROW_CHAR_CODE, number: Number(numberText) };
}
