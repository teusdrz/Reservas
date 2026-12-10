import { SeatLayout } from '../../../src/modules/events/domain/seat-layout';
import { validateSeatSelection } from '../../../src/modules/reservations/domain/seat-selection';
import { ValidationError } from '../../../src/shared/domain/errors';

describe('validateSeatSelection', () => {
  const layout = SeatLayout.create(10, 20);

  it('aceita de 1 a 6 assentos existentes, preservando a ordem', () => {
    expect(validateSeatSelection(['B8', 'B7'], layout)).toEqual(['B8', 'B7']);
    expect(validateSeatSelection(['A1', 'A2', 'A3', 'A4', 'A5', 'A6'], layout)).toHaveLength(6);
  });

  it.each([
    [[], 'de 1 a 6'],
    [['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7'], 'de 1 a 6'],
    [['A1', 'A1'], 'repetidos'],
    [['K1'], 'inexistentes'],
    [['A21'], 'inexistentes'],
    [['zz'], 'inexistentes'],
  ])('rejeita %j (%s)', (seatIds, message) => {
    expect(() => validateSeatSelection(seatIds, layout)).toThrow(ValidationError);
    expect(() => validateSeatSelection(seatIds, layout)).toThrow(message);
  });
});
