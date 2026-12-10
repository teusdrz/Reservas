import { ValidationError } from '../../../shared/domain/errors';
import type { SeatLayout } from '../../events/domain/seat-layout';

export const MAX_SEATS_PER_RESERVATION = 6;

/**
 * Regras do pedido de assentos: 1..6 assentos, sem repetição, todos existentes no evento.
 * Retorna a lista na ordem enviada (a ordem faz parte do corpo para fins de idempotência).
 */
export function validateSeatSelection(
  seatIds: readonly string[],
  layout: SeatLayout,
): readonly string[] {
  if (seatIds.length < 1 || seatIds.length > MAX_SEATS_PER_RESERVATION) {
    throw new ValidationError(`seatIds deve conter de 1 a ${MAX_SEATS_PER_RESERVATION} assentos`);
  }
  const seen = new Set<string>();
  const duplicated = new Set<string>();
  for (const seatId of seatIds) {
    if (seen.has(seatId)) duplicated.add(seatId);
    seen.add(seatId);
  }
  if (duplicated.size > 0) {
    throw new ValidationError(`Assentos repetidos na requisição: ${[...duplicated].join(', ')}`);
  }
  const unknown = seatIds.filter((seatId) => !layout.contains(seatId));
  if (unknown.length > 0) {
    throw new ValidationError(`Assentos inexistentes neste evento: ${unknown.join(', ')}`);
  }
  return [...seatIds];
}
