import { formatSeatId, parseSeatId, rowLabel } from '../../../src/modules/events/domain/seat-id';

describe('seat id', () => {
  it.each([
    ['A1', { row: 0, number: 1 }],
    ['B7', { row: 1, number: 7 }],
    ['Z100', { row: 25, number: 100 }],
  ])('interpreta %s', (raw, expected) => {
    expect(parseSeatId(raw)).toEqual(expected);
  });

  it.each(['', 'a1', 'A0', 'A01', '1A', 'AA1', 'A1000', ' A1', 'A-1', 'Ä1'])(
    'rejeita %p',
    (raw) => {
      expect(parseSeatId(raw)).toBeNull();
    },
  );

  it('formata a partir da posição (ida e volta)', () => {
    expect(formatSeatId({ row: 2, number: 15 })).toBe('C15');
    expect(parseSeatId(formatSeatId({ row: 25, number: 99 }))).toEqual({ row: 25, number: 99 });
  });

  it('valida o índice da fileira', () => {
    expect(rowLabel(0)).toBe('A');
    expect(() => rowLabel(26)).toThrow(RangeError);
    expect(() => rowLabel(-1)).toThrow(RangeError);
  });
});
