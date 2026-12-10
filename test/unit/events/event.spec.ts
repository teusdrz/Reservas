import {
  buildEventChanges,
  formatInstant,
  normalizeEventName,
  parseInstant,
} from '../../../src/modules/events/domain/event';
import { ValidationError } from '../../../src/shared/domain/errors';

describe('event domain', () => {
  describe('parseInstant', () => {
    it.each([
      ['2027-03-10T20:00:00Z', '2027-03-10T20:00:00.000Z'],
      ['2027-03-10T20:00Z', '2027-03-10T20:00:00.000Z'],
      ['2027-03-10T17:00:00-03:00', '2027-03-10T20:00:00.000Z'],
      ['2027-03-10T20:00:00.123Z', '2027-03-10T20:00:00.123Z'],
      ['2028-02-29T00:00:00Z', '2028-02-29T00:00:00.000Z'],
    ])('aceita %s', (raw, iso) => {
      expect(parseInstant(raw).toISOString()).toBe(iso);
    });

    it.each([
      '2027-03-10',
      '2027-03-10T20:00:00',
      '2027-02-30T00:00:00Z',
      '2027-13-01T00:00:00Z',
      'amanhã',
      '2027-03-10T25:00:00Z',
    ])('rejeita %p', (raw) => {
      expect(() => parseInstant(raw)).toThrow(ValidationError);
    });
  });

  it('formata instantes sem milissegundos zerados', () => {
    expect(formatInstant(new Date('2027-03-10T20:00:00.000Z'))).toBe('2027-03-10T20:00:00Z');
    expect(formatInstant(new Date('2027-03-10T20:00:00.120Z'))).toBe('2027-03-10T20:00:00.120Z');
  });

  it('normaliza o nome e valida tamanho', () => {
    expect(normalizeEventName('  Show  ')).toBe('Show');
    expect(() => normalizeEventName('   ')).toThrow(ValidationError);
    expect(() => normalizeEventName('x'.repeat(201))).toThrow(ValidationError);
  });

  it('exige ao menos um campo editável', () => {
    expect(() => buildEventChanges({})).toThrow(ValidationError);
    expect(buildEventChanges({ name: 'Novo' })).toEqual({ name: 'Novo' });
    expect(buildEventChanges({ startsAt: '2027-01-01T00:00:00Z' }).startsAt?.toISOString()).toBe(
      '2027-01-01T00:00:00.000Z',
    );
  });
});
