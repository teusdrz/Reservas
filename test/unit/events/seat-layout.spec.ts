import { SeatLayout } from '../../../src/modules/events/domain/seat-layout';
import { ValidationError } from '../../../src/shared/domain/errors';

describe('SeatLayout', () => {
  it('gera os assentos em ordem natural (A1..A20, B1..)', () => {
    const layout = SeatLayout.create(10, 20);
    const seats = [...layout.seats()];
    expect(layout.capacity).toBe(200);
    expect(seats).toHaveLength(200);
    expect(seats.slice(0, 3).map((s) => s.id)).toEqual(['A1', 'A2', 'A3']);
    expect(seats[20]?.id).toBe('B1');
    expect(seats.at(-1)?.id).toBe('J20');
    expect(new Set(seats.map((s) => s.id)).size).toBe(200);
  });

  it('suporta os limites máximos (26 x 100)', () => {
    const layout = SeatLayout.create(26, 100);
    expect(layout.capacity).toBe(2600);
    expect(layout.contains('Z100')).toBe(true);
  });

  it.each([
    [0, 10],
    [27, 10],
    [10, 0],
    [10, 101],
    [1.5, 10],
  ])('rejeita layout inválido %i x %i', (rows, seatsPerRow) => {
    expect(() => SeatLayout.create(rows, seatsPerRow)).toThrow(ValidationError);
  });

  it('sabe se um assento pertence ao mapa', () => {
    const layout = SeatLayout.create(2, 5);
    expect(layout.contains('B5')).toBe(true);
    expect(layout.contains('B6')).toBe(false);
    expect(layout.contains('C1')).toBe(false);
    expect(layout.contains('invalid')).toBe(false);
  });
});
